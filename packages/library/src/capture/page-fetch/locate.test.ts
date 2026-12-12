import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { locateBrowser, PAGE_BROWSER_VERSION } from "./locate.js";

let tools: string;
beforeEach(() => { tools = mkdtempSync(join(tmpdir(), "ao-locate-")); });
afterEach(() => rmSync(tools, { recursive: true, force: true }));

it("uses the managed platform and marker, never searching PATH or falling back on a bad override", async () => {
  const platform = process.platform === "darwin" ? "mac-arm64" : "linux64";
  const folder = join(tools, "page-browser");
  const dir = join(folder, "browser", "chrome-headless-shell-" + platform);
  const executable = join(dir, "chrome-headless-shell");
  mkdirSync(dir, { recursive: true });
  writeFileSync(executable, "", { mode: 0o755 });
  expect(await locateBrowser(tools, { PATH: dir })).toBeUndefined();
  writeFileSync(join(folder, ".installed.json"), JSON.stringify({ component: "page-browser", version: PAGE_BROWSER_VERSION }));
  expect(await locateBrowser(tools, {})).toEqual({ executable, version: "158.0.8127.107", folder, source: "managed" });
  expect(await locateBrowser(tools, { AO_PAGE_BROWSER_BIN: join(dir, "missing") })).toBeUndefined();
  chmodSync(executable, 0o644);
  expect(await locateBrowser(tools, {})).toBeUndefined();
});

it("requires an explicit executable file for the override", async () => {
  const executable = join(tools, "stand-in");
  writeFileSync(executable, "", { mode: 0o755 });
  expect(await locateBrowser(tools, { AO_PAGE_BROWSER_BIN: executable })).toMatchObject({ source: "override", executable });
  symlinkSync(executable, executable + "-link");
  expect(await locateBrowser(tools, { AO_PAGE_BROWSER_BIN: executable + "-link" })).toBeUndefined();
});
