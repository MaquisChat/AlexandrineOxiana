// Tests for scripts/ci-browser-deps.mjs: the apt package list Playwright would install with --with-deps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const script = join(here, "ci-browser-deps.mjs");
const PACKAGE_DIRS = ["e2e", "apps/browser-extension"];
const installed = PACKAGE_DIRS.every((d) => existsSync(join(root, d, "node_modules", "@playwright", "test")));

function list(browser, dir, env = {}) {
  const r = spawnSync(process.execPath, [script, browser, ...(dir ? [dir] : [])], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { ...r, packages: r.stdout.split(/\s+/).filter(Boolean) };
}

/** What Playwright itself would hand to apt-get: run its own install-deps with an apt-get stub that records the call. */
function playwrightOwnList(dir, browser) {
  const tmp = mkdtempSync(join(tmpdir(), "ci-browser-deps-"));
  const bin = join(tmp, "bin");
  mkdirSync(bin);
  const out = join(tmp, "apt.log");
  writeFileSync(join(bin, "apt-get"), `#!/bin/bash\necho "$@" >> "${out}"\n`);
  chmodSync(join(bin, "apt-get"), 0o755);
  const r = spawnSync(join(root, dir, "node_modules", ".bin", "playwright"), ["install-deps", browser], {
    cwd: join(root, dir),
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: "ubuntu24.04-x64" },
  });
  assert.equal(r.status, 0, r.stderr);
  const install = readLines(out).find((l) => l.startsWith("install "));
  assert.ok(install, "Playwright did not call apt-get install");
  return install.replace(/^install -y --no-install-recommends /, "").split(" ").sort();
}
import { readFileSync } from "node:fs";
const readLines = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean);

for (const dir of PACKAGE_DIRS) {
  for (const browser of ["chromium", "webkit"]) {
    test(`${browser} list for ${dir} is non-empty, has no duplicates and includes the shared tools`, { skip: !installed && "dependencies are not installed" }, () => {
      const r = list(browser, dir);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.packages.length > 10, `only ${r.packages.length} packages`);
      assert.equal(new Set(r.packages).size, r.packages.length);
      assert.ok(r.packages.includes("xvfb"));
      assert.ok(r.packages.includes(browser === "chromium" ? "libnss3" : "libicu74"));
    });

    test(`${browser} list for ${dir} equals the list Playwright's own install-deps passes to apt-get`, {
      skip: (!installed && "dependencies are not installed") || (process.getuid?.() !== 0 && "needs root so Playwright runs apt-get directly"),
    }, () => {
      const r = list(browser, dir);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual([...r.packages].sort(), playwrightOwnList(dir, browser));
    });
  }
}

test("the chromium and webkit lists differ", { skip: !installed && "dependencies are not installed" }, () => {
  assert.notDeepEqual(list("chromium", "e2e").packages, list("webkit", "e2e").packages);
});

function failsLoudly(r) {
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^::error::/m);
  assert.equal(r.stdout.trim(), "", "must print no package names on failure");
}

test("an unknown browser fails loudly", () => failsLoudly(list("netscape", "e2e")));
test("no browser fails loudly", () => failsLoudly(list("", "e2e")));
test("an unknown operating system fails loudly", { skip: !installed && "dependencies are not installed" }, () =>
  failsLoudly(list("chromium", "e2e", { CI_BROWSER_DEPS_OS: "ubuntu99.04-x64" })));
test("a directory without Playwright fails loudly", () => failsLoudly(list("chromium", mkdtempSync(join(tmpdir(), "ci-browser-deps-")))));

function fakePlaywright(table) {
  const dir = mkdtempSync(join(tmpdir(), "ci-browser-deps-fake-"));
  const put = (rel, text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  put("package.json", "{}");
  put("node_modules/@playwright/test/package.json", '{"name":"@playwright/test"}');
  put("node_modules/playwright/package.json", '{"name":"playwright"}');
  put("node_modules/playwright-core/package.json", '{"name":"playwright-core","exports":{"./lib/coreBundle":"./lib/coreBundle.js","./package.json":"./package.json"}}');
  put("node_modules/playwright-core/lib/coreBundle.js", table);
  return dir;
}

test("an empty list in Playwright's table fails loudly", () => {
  const dir = fakePlaywright('deps = {\n "ubuntu24.04-x64": {\n tools: ["xvfb"],\n chromium: [],\n webkit: ["libicu74"]\n }\n};');
  failsLoudly(list("chromium", dir));
});

test("a table that cannot be found fails loudly", () => {
  failsLoudly(list("chromium", fakePlaywright("// no table here")));
});

test("a small table is read as written (tools first, then the browser, no repeats)", () => {
  const dir = fakePlaywright('deps = {\n "ubuntu24.04-x64": {\n tools: ["xvfb", "libx"],\n chromium: ["libnss3", "libx"],\n webkit: ["libicu74"]\n }\n};');
  const r = list("chromium", dir);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.packages, ["xvfb", "libx", "libnss3"]);
});
