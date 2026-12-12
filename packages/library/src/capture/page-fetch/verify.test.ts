import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, readFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkBrowserBeforeStart, checkWithManifestPin } from "./verify.js";

let tools: string;
let folder: string;
let dir: string;
let exe: string;
let manifest: string;
let marker: string;
const platform = process.platform === "darwin" ? "mac-arm64" : "linux64";
const prefix = "browser/chrome-headless-shell-" + platform;
const names = ["chrome-headless-shell", "lib.so", "libvulkan.so.1", "lib.dylib", "resources.pak"];
let fixturePin: string;
const manifestDigest = () => createHash("sha256").update(readFileSync(manifest)).digest("hex");
const check = () => checkWithManifestPin(tools, {}, fixturePin);
const changed = { ok: false, code: "changed" };
beforeEach(() => {
  tools = mkdtempSync(join(tmpdir(), "ao-check-"));
  folder = join(tools, "page-browser");
  dir = join(folder, prefix);
  exe = join(dir, names[0]!);
  mkdirSync(dir, { recursive: true });
  marker = join(folder, ".installed.json");
  manifest = join(folder, "files.json");
  writeFileSync(marker, JSON.stringify({ component: "page-browser", version: "158.0.8127.107" }));
  writeFileSync(manifest, JSON.stringify(Object.fromEntries(names.map((name) => {
    writeFileSync(join(dir, name), "data", { mode: 0o755 });
    return [prefix + "/" + name, { size: 4, sha256: createHash("sha256").update("data").digest("hex") }];
  }))));
  fixturePin = manifestDigest();
});
afterEach(() => rmSync(tools, { recursive: true, force: true }));

it("rejects a replacement executable even when files.json is rewritten to match", async () => {
  writeFileSync(exe, "datX");
  const files = JSON.parse(readFileSync(manifest, "utf8"));
  files[prefix + "/chrome-headless-shell"].sha256 = createHash("sha256").update("datX").digest("hex");
  writeFileSync(manifest, JSON.stringify(files));
  expect(await checkBrowserBeforeStart(tools, {})).toEqual(changed);
  expect(await check()).toEqual(changed);
});

it("checks the exact manifest bytes before accepting the installation", async () => {
  appendFileSync(manifest, "\n");
  expect(await check()).toEqual(changed);
});

it.each(names.slice(0, 4))("rechecks %s on every start, even if only one byte changed", async (name) => {
  expect(await check()).toMatchObject({ ok: true, found: { executable: exe } });
  writeFileSync(join(dir, name), "datX");
  expect(await check()).toEqual(changed);
});

it.each(["extra", "missing", "manifest", "unsafe path", "mode", "directory mode", "link", "ancestor", "root"])(
  "refuses a changed install (%s)", async (kind) => {
    switch (kind) {
      case "extra": writeFileSync(join(folder, "extra"), ""); break;
      case "missing": rmSync(join(dir, "resources.pak")); break;
      case "manifest": rmSync(manifest); break;
      case "unsafe path": writeFileSync(manifest, '{"../file":{}}'); break;
      case "mode": chmodSync(manifest, 0o664); break;
      case "directory mode": chmodSync(dir, 0o777); break;
      case "link": symlinkSync(exe, join(dir, "link")); break;
      case "ancestor":
      case "root": {
        const path = kind === "ancestor" ? dir : folder;
        renameSync(path, join(tools, "other"));
        symlinkSync(join(tools, "other"), path);
      }
    }
    expect(await check()).toEqual(changed);
  },
);

it("distinguishes outdated and missing installs, and bypasses the manifest only for explicit overrides", async () => {
  writeFileSync(marker, JSON.stringify({ component: "page-browser", version: "157.0.1.2" }));
  expect(await checkBrowserBeforeStart(tools, {})).toEqual({ ok: false, code: "outdated" });
  rmSync(manifest);
  expect(await checkBrowserBeforeStart(tools, { AO_PAGE_BROWSER_BIN: exe })).toMatchObject({ ok: true });
  rmSync(folder, { recursive: true });
  expect(await checkBrowserBeforeStart(tools, {})).toEqual({ ok: false, code: "not-installed" });
});

it.runIf(process.env.AO_TEST_PAGE_BENCHMARK === "1")("measures verification of a 215 MB fixture", async () => {
  const block = Buffer.alloc(1_000_000, 42);
  const hash = createHash("sha256");
  writeFileSync(exe, "");
  for (let i = 0; i < 215; i++) {
    hash.update(block);
    appendFileSync(exe, block);
  }
  const files = JSON.parse(readFileSync(manifest, "utf8"));
  files[prefix + "/chrome-headless-shell"] = { size: 215_000_000, sha256: hash.digest("hex") };
  writeFileSync(manifest, JSON.stringify(files));
  fixturePin = manifestDigest();
  const start = performance.now();
  expect(await check()).toMatchObject({ ok: true });
  console.info("215 MB verification (ms)", Math.round(performance.now() - start));
});
