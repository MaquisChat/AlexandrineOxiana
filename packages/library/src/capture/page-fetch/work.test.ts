import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { GONE, momentOf, UNKNOWN } from "../../working-copies.js";
import { darwinBrowserArgs, makeWorkFolder, pageWorkRoot, sweepPageWork } from "./work.js";

// The disk refuses to remove or make what is named here. A folder's removal takes its entries by name, so the
// marker goes first, and stops at the refused one: as one recursive removal may do.
const refuse = vi.hoisted(() => ({ removing: new Set<string>(), making: new Set<string>() }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const last = (path: unknown) => String(path).split("/").at(-1)!;
  const no = () => { throw Object.assign(Error("EIO"), { code: "EIO" }); };
  const rmSync: typeof fs.rmSync = (path, options) => {
    if (refuse.removing.has(last(path))) no();
    if (refuse.removing.size && options?.recursive && fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      for (const name of fs.readdirSync(path).sort()) rmSync(path + "/" + name, options);
    }
    fs.rmSync(path, options);
  };
  const mkdirSync = ((path: string, options: object) =>
    refuse.making.has(last(path)) ? no() : fs.mkdirSync(path, options)) as typeof fs.mkdirSync;
  return { ...fs, rmSync, mkdirSync };
});

let config: string;
let root: string;
beforeEach(() => {
  config = mkdtempSync(join(tmpdir(), "ao-work-"));
  root = pageWorkRoot(config);
});
afterEach(() => {
  refuse.removing.clear();
  refuse.making.clear();
  rmSync(config, { recursive: true, force: true });
});

const MARKER = ".ao-page-work";
const STARTED = "started";
const then = "0123456789ab";
const now = "ba9876543210";

/** A folder as a run of the app with this process number leaves it. `moment`: when that run was started. */
function leftover(owner: number, { marked = true, moment }: { marked?: boolean; moment?: string } = {}) {
  const path = join(root, owner + "-" + randomUUID());
  mkdirSync(path, { mode: 0o700, recursive: true });
  chmodSync(root, 0o700);
  for (const name of ["profile", "home", "tmp"]) mkdirSync(join(path, name), { mode: 0o700 });
  writeFileSync(join(path, "profile", "Cookies"), "private");
  writeFileSync(join(path, "browser.pid"), "999999", { mode: 0o600 });
  if (moment !== undefined) writeFileSync(join(path, STARTED), moment, { mode: 0o600 });
  if (marked) writeFileSync(join(path, MARKER), path, { mode: 0o600 });
  return path;
}

/** The system's answers: when the program that has a number now was started. */
const system = (moment: string) => ({
  alive: vi.fn((_pid: number) => moment !== GONE), moment: vi.fn(async (_pid: number) => moment),
  command: vi.fn((_pid: number): string[] => []), kill: vi.fn(),
});
const other = process.pid === 12345 ? 12346 : 12345;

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
  writeFileSync(join(unrelated, "keep"), "");
  symlinkSync(config, join(root, "7777-" + randomUUID()));
  const browser = process.pid === 5555 ? 5556 : 5555;
  // Made by an earlier run of the app: this one keeps the folders that it made itself.
  const [stale, wrong] = [leftover(other), leftover(other)];
  for (const path of [stale, wrong]) writeFileSync(join(path, "browser.pid"), String(browser));
  const processes = {
    alive: vi.fn((_pid: number) => true),
    moment: vi.fn(async (_pid: number) => UNKNOWN),
    command: vi.fn(() => ["/bin/chrome-headless-shell", "--user-data-dir=" + join(stale, "profile"), "--remote-debugging-pipe"]),
    kill: vi.fn(),
  };
  expect(await sweepPageWork(root, processes)).toEqual({ removed: 0, killed: 0 });
  processes.alive.mockImplementation((pid: number) => pid === browser);
  processes.moment.mockResolvedValue(GONE);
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

it("notes when its process was started, and leaves the marker as older versions read it", async () => {
  const work = await makeWorkFolder(root);
  expect(readFileSync(join(work.path, STARTED), "utf8")).toBe(await momentOf(process.pid));
  expect(readFileSync(join(work.path, MARKER), "utf8")).toBe(work.path);
  expect(lstatSync(join(work.path, STARTED)).mode & 0o777).toBe(0o600);
});

it.each(["profile", "tmp", "browser.pid", STARTED])("finishes at the next start a removal that %s stopped (FR-999)", async stuck => {
  const path = leftover(other, { moment: then });
  refuse.removing.add(stuck);
  const first = await sweepPageWork(root, system(GONE)).catch(() => "stopped");
  expect(readFileSync(join(path, MARKER), "utf8")).toBe(path);
  expect(first).toEqual({ removed: 0, killed: 0 });
  expect(existsSync(join(path, "home"))).toBe(false);
  expect(existsSync(join(path, "profile"))).toBe(stuck === "profile");
  refuse.removing.clear();
  expect(await sweepPageWork(root, system(GONE))).toEqual({ removed: 1, killed: 0 });
  expect(readdirSync(root)).toEqual([]);
});

it("keeps the number of the browser until everything private is gone", async () => {
  const path = leftover(other);
  refuse.removing.add("profile");
  await sweepPageWork(root, system(GONE));
  expect(existsSync(join(path, "browser.pid"))).toBe(true);
});

it("goes on to the next leftover when one cannot be removed", async () => {
  const paths = [leftover(other), leftover(other)].sort();
  mkdirSync(join(paths[0]!, "stuck"));
  refuse.removing.add("stuck");
  expect(await sweepPageWork(root, system(GONE))).toEqual({ removed: 1, killed: 0 });
  expect(readdirSync(root)).toEqual([basename(paths[0]!)]);
});

it("keeps the marker when the end of a run cannot remove everything, and can be asked again", async () => {
  const work = await makeWorkFolder(root);
  writeFileSync(join(work.tmp, "download"), "private");
  refuse.removing.add("profile");
  expect(() => work.removeSync()).toThrow();
  expect(readFileSync(join(work.path, MARKER), "utf8")).toBe(work.path);
  expect(existsSync(work.tmp)).toBe(false);
  refuse.removing.clear();
  work.removeSync();
  expect(readdirSync(root)).toEqual([]);
});

it("keeps the marker when a folder that could not be made cannot be removed either (FR-1148)", async () => {
  await makeWorkFolder(root).then(work => work.removeSync());
  refuse.making.add("tmp");
  await expect(makeWorkFolder(root)).rejects.toThrow("EIO");
  expect(readdirSync(root)).toEqual([]);
  refuse.removing.add("profile");
  await expect(makeWorkFolder(root)).rejects.toThrow("EIO");
  const path = join(root, readdirSync(root)[0]!);
  expect(readFileSync(join(path, MARKER), "utf8")).toBe(path);
});

it.each<[string, string | undefined, string, boolean]>([
  ["another program has the number now", then, now, true],
  ["its program still runs", now, now, false],
  ["the system does not say when the program was started", then, UNKNOWN, false],
  ["an older version noted no moment", undefined, now, false],
  ["the noted moment cannot be read", "0", now, false],
  ["its program has ended, and an older version noted no moment", undefined, GONE, true],
])("decides by the moment of the start whose folder it is: %s", async (_, noted, running, goes) => {
  const marked = leftover(other, noted === undefined ? {} : { moment: noted });
  const unmarked = leftover(other, { marked: false, ...(noted === undefined ? {} : { moment: noted }) });
  expect(await sweepPageWork(root, system(running))).toEqual({ removed: goes ? 2 : 0, killed: 0 });
  for (const path of [marked, unmarked]) expect(existsSync(join(path, "profile", "Cookies"))).toBe(!goes);
});

it.each([now, UNKNOWN])("takes a leftover with its own number, never a folder of its own (moment: %s)", async running => {
  const mine = await makeWorkFolder(root);
  rmSync(join(mine.path, STARTED));
  const unknown = leftover(process.pid);
  const earlier = leftover(process.pid, { moment: then });
  expect(await sweepPageWork(root, system(running))).toEqual({ removed: 2, killed: 0 });
  expect([unknown, earlier].filter(path => existsSync(path))).toEqual([]);
  expect(existsSync(mine.profile)).toBe(true);
  mine.removeSync();
  expect(readdirSync(root)).toEqual([]);
});

it("leaves a folder with its own number and its own moment, also when this run does not know that it made it", async () => {
  const path = leftover(process.pid, { moment: now });
  expect(await sweepPageWork(root, system(now))).toEqual({ removed: 0, killed: 0 });
  expect(existsSync(join(path, "profile", "Cookies"))).toBe(true);
});

it("takes a leftover of number 1, which the first program of every computer has", async () => {
  const living = leftover(1, { moment: now });
  leftover(1, { moment: then });
  expect(await sweepPageWork(root, system(now))).toEqual({ removed: 1, killed: 0 });
  expect(readdirSync(root)).toEqual([basename(living)]);
});

it.each([
  ["the moment", true], ["the moment", false], ["the browser", true], ["the browser", false],
] as const)("leaves a folder put in the leftover's place while the system is asked for %s (marker: %s)", async (asked, marked) => {
  const path = leftover(other, { marked, moment: then });
  const processes = system(GONE);
  processes.alive.mockReturnValue(true);
  const exchange = () => {
    const next = leftover(other, { marked, moment: then });
    renameSync(path, join(config, "aside"));
    renameSync(next, path);
    if (marked) writeFileSync(join(path, MARKER), path);
  };
  if (asked === "the moment") processes.moment.mockImplementation(async () => { exchange(); return GONE; });
  else processes.command.mockImplementation(() => { exchange(); return []; });
  expect(await sweepPageWork(root, processes)).toEqual({ removed: 0, killed: 0 });
  expect(processes.command).toHaveBeenCalledTimes(asked === "the moment" ? 0 : 1);
  expect(existsSync(join(config, "aside"))).toBe(true);
  expect(existsSync(join(path, "profile", "Cookies"))).toBe(true);
});

it("takes a folder whose marker is empty, as a loss of power may leave it, by the rule for one without a marker", async () => {
  const [path, living, unknown] = [leftover(other), leftover(1, { moment: now }), leftover(other)];
  writeFileSync(join(unknown, "keep"), "");
  for (const each of [path, living, unknown]) writeFileSync(join(each, MARKER), "");
  const processes = system(now);
  processes.moment.mockImplementation(async pid => pid === other ? GONE : now);
  expect(await sweepPageWork(root, processes)).toEqual({ removed: 1, killed: 0 });
  expect([path, living, unknown].map(each => existsSync(each))).toEqual([false, true, true]);
});

it("asks the system itself about a program that runs", async () => {
  const program = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  onTestFinished(() => { program.kill("SIGKILL"); });
  await once(program, "spawn");
  const moment = await momentOf(program.pid!);
  const living = leftover(program.pid!, { moment });
  const earlier = leftover(program.pid!, { moment: moment === then ? now : then });
  expect(await sweepPageWork(root)).toEqual({ removed: 1, killed: 0 });
  expect(existsSync(living)).toBe(true);
  expect(existsSync(earlier)).toBe(false);
  program.kill("SIGKILL");
  await once(program, "exit");
  expect(await sweepPageWork(root)).toEqual({ removed: 1, killed: 0 });
});

it("takes a folder without a marker that holds only the app's own entries, whole or in part", async () => {
  leftover(other, { marked: false, moment: then });
  const part = leftover(other, { marked: false });
  for (const name of ["home", "tmp", "browser.pid"]) rmSync(join(part, name), { recursive: true });
  mkdirSync(join(root, other + "-" + randomUUID()), { mode: 0o700 });
  expect(await sweepPageWork(root, system(GONE))).toEqual({ removed: 3, killed: 0 });
  expect(readdirSync(root)).toEqual([]);
});

it.each<[string, (path: string) => void]>([
  ["one unknown file", path => writeFileSync(join(path, "keep"), "")],
  ["an unknown folder", path => mkdirSync(join(path, "keep"))],
  ["a marker with another text", path => writeFileSync(join(path, MARKER), "other", { mode: 0o600 })],
  ["a marker that is a link", path => symlinkSync("nowhere", join(path, MARKER))],
  ["a link in the place of the profile", path => {
    rmSync(join(path, "profile"), { recursive: true });
    symlinkSync(config, join(path, "profile"));
  }],
  ["a file in the place of the profile", path => {
    rmSync(join(path, "profile"), { recursive: true });
    writeFileSync(join(path, "profile"), "");
  }],
  ["a folder in the place of the browser's number", path => {
    rmSync(join(path, "browser.pid"));
    mkdirSync(join(path, "browser.pid"));
  }],
  ["a profile open to others", path => chmodSync(join(path, "profile"), 0o755)],
  ["other rights", path => chmodSync(path, 0o750)],
  ["a name that is not the app's", path => renameSync(path, join(root, other + "-notes"))],
])("leaves a folder without a marker alone: %s", async (_, change) => {
  const path = leftover(other, { marked: false });
  change(path);
  const before = readdirSync(root).map(name => [name, readdirSync(join(root, name)).sort()]);
  expect(await sweepPageWork(root, system(GONE))).toEqual({ removed: 0, killed: 0 });
  expect(readdirSync(root).map(name => [name, readdirSync(join(root, name)).sort()])).toEqual(before);
});

it.runIf(process.getuid?.() === 0)("leaves another person's folder alone", async () => {
  const { chownSync } = await import("node:fs");
  chownSync(leftover(other, { marked: false }), 12345, 12345);
  expect(await sweepPageWork(root, system(GONE))).toEqual({ removed: 0, killed: 0 });
});

it("removes a link in a leftover without following it", async () => {
  const outside = join(config, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep"), "");
  const path = leftover(other);
  symlinkSync(outside, join(path, "link"));
  symlinkSync(outside, join(path, "profile", "link"));
  expect(await sweepPageWork(root, system(GONE))).toEqual({ removed: 1, killed: 0 });
  expect(readdirSync(outside)).toEqual(["keep"]);
});
