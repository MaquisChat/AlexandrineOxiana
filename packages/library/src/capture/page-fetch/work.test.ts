import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { darwinBrowserArgs, makeWorkFolder, pageWorkRoot, sweepPageWork } from "./work.js";

let config: string;
let root: string;
beforeEach(() => {
  config = mkdtempSync(join(tmpdir(), "ao-work-"));
  root = pageWorkRoot(config);
});
afterEach(() => rmSync(config, { recursive: true, force: true }));

it("keeps each private run under the configured page-work and removes it synchronously", async () => {
  expect(root).toBe(join(config, "page-work"));
  const work = await makeWorkFolder(root);
  expect(basename(work.path)).toMatch(new RegExp("^" + process.pid + "-[a-f0-9-]{36}$"));
  for (const dir of [root, work.path, work.home, work.tmp, work.profile]) {
    expect(lstatSync(dir).mode & 0o777).toBe(0o700);
  }
  work.removeSync();
  work.removeSync();
  expect(readdirSync(root)).toEqual([]);
});

it("refuses arbitrary roots, symlinked roots and swapped run directories", async () => {
  await expect(makeWorkFolder(config)).rejects.toThrow();
  symlinkSync(config, root);
  await expect(makeWorkFolder(root)).rejects.toThrow();
  await expect(sweepPageWork(root)).rejects.toThrow();
  rmSync(root);
  const work = await makeWorkFolder(root);
  renameSync(work.path, join(root, "old"));
  mkdirSync(work.path, { mode: 0o700 });
  expect(() => work.removeSync()).toThrow();
  expect(existsSync(work.path)).toBe(true);
});

it("sweeps marked dead runs only and requires the exact browser profile and pipe before signalling", async () => {
  const current = await makeWorkFolder(root);
  const unrelated = join(root, "8888-" + randomUUID());
  mkdirSync(unrelated, { mode: 0o700 });
  symlinkSync(config, join(root, "7777-" + randomUUID()));
  const owner = process.pid === 12345 ? 12346 : 12345;
  const browser = process.pid === 5555 ? 5556 : 5555;
  const descriptor = Object.getOwnPropertyDescriptor(process, "pid")!;
  Object.defineProperty(process, "pid", { value: owner });
  const [stale, wrong] = await Promise.all([makeWorkFolder(root), makeWorkFolder(root)])
    .finally(() => Object.defineProperty(process, "pid", descriptor));
  for (const work of [stale, wrong]) writeFileSync(join(work.path, "browser.pid"), String(browser));
  const processes = {
    alive: vi.fn((_pid: number) => true),
    command: vi.fn(() => ["/bin/chrome-headless-shell", "--user-data-dir=" + stale.profile, "--remote-debugging-pipe"]),
    kill: vi.fn(),
  };
  expect(await sweepPageWork(root, processes)).toEqual({ removed: 0, killed: 0 });
  processes.alive.mockImplementation((pid: number) => pid === browser);
  expect(await sweepPageWork(root, processes)).toEqual({ removed: 2, killed: 1 });
  expect(processes.kill.mock.calls).toEqual([[browser]]);
  expect(existsSync(current.path)).toBe(true);
  expect(existsSync(unrelated)).toBe(true);
});

it("recognizes the persistent browser's final pipe flag in Darwin ps output while preserving path spaces", () => {
  const exe = join(config, "Application Support", "chrome-headless-shell");
  const profile = "--user-data-dir=" + join(root, "a run", "profile");
  const line = [exe, profile, "--remote-debugging-pipe", "about:blank"].join(" ");
  expect(darwinBrowserArgs(exe, line)).toEqual([exe, profile, "--remote-debugging-pipe", "about:blank"]);
  expect(darwinBrowserArgs(exe, "other " + line)).toEqual([]);
});
