#!/usr/bin/env node
// Prints the apt packages `playwright install --with-deps <browser>` would install, on one line.
//
// Usage: node scripts/ci-browser-deps.mjs <chromium|firefox|webkit> [package-dir]
//   package-dir: a workspace package that depends on @playwright/test (default: the current directory);
//   the Playwright version it resolves to is the one the browser install will use.
//   CI_BROWSER_DEPS_OS: Playwright's platform name (default ubuntu24.04-x64, the runner).
//
// Why this exists: `--with-deps` runs its own `apt-get update` and `apt-get install` with no time limit and no
// fallback mirror (CI #540). The CI workflow gets the packages through scripts/ci-apt-install.sh instead
// and then installs the browser alone. The list is read from Playwright's own dependency table (the same
// table `--with-deps` uses: the browser's group plus the shared "tools" group). Playwright does not export
// the table and `install-deps --dry-run` does not print the list, so the table is read from the text of
// playwright-core's bundle; if it cannot be found, or a list is empty, this fails with an `::error::` line
// and a non-zero exit status, so a step can never quietly install nothing.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const BROWSERS = ["chromium", "firefox", "webkit"];

function fail(message) {
  console.error(`::error::ci-browser-deps: ${message}`);
  process.exit(1);
}

function bundlePath(packageDir) {
  let req = createRequire(resolve(packageDir, "package.json"));
  try {
    req = createRequire(req.resolve("@playwright/test/package.json"));
    req = createRequire(req.resolve("playwright/package.json"));
    return req.resolve("playwright-core/lib/coreBundle");
  } catch (error) {
    return fail(`cannot find Playwright from ${resolve(packageDir)} (${error.code ?? error.message}); is it installed?`);
  }
}

/** The text of the object literal for one platform in the bundle's dependency table, or null. */
function platformBlock(source, platform) {
  const start = source.indexOf(`"${platform}": {\n`);
  if (start < 0) return null;
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
  }
  return null;
}

function group(block, name) {
  const match = new RegExp(`(?:^|\\s)${name}: \\[([^\\]]*)\\]`).exec(block);
  return match ? [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : null;
}

const [browser, packageDir = "."] = process.argv.slice(2);
const platform = process.env.CI_BROWSER_DEPS_OS || "ubuntu24.04-x64";

if (!BROWSERS.includes(browser)) fail(`unknown browser "${browser ?? ""}"; expected one of ${BROWSERS.join(", ")}`);

const file = bundlePath(packageDir);
const block = platformBlock(readFileSync(file, "utf8"), platform);
if (!block) fail(`Playwright's dependency table in ${file} has no entry for ${platform}`);

const lists = {};
for (const name of ["tools", browser]) {
  lists[name] = group(block, name);
  if (!lists[name] || lists[name].length === 0) fail(`Playwright's list "${name}" for ${platform} is missing or empty in ${file}`);
}
console.log([...new Set([...lists.tools, ...lists[browser]])].join(" "));
