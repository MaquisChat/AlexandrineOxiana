import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync, type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { checkAncestors, checkedEntry, checkedText } from "./locate.js";

export function pageWorkRoot(appConfigDir: string): string {
  return join(appConfigDir, "page-work");
}

export interface WorkFolder {
  path: string;
  profile: string;
  home: string;
  tmp: string;
  removeSync(): void;
}

function privateDir(path: string): Stats {
  const stat = checkedEntry(path, "directory");
  if ((stat.mode & 0o777) !== 0o700) throw new Error("Unsafe page work folder");
  return stat;
}

function checkRoot(root: string, create = false): boolean {
  if (pageWorkRoot(dirname(root)) !== root) throw new Error("Invalid page work root");
  checkAncestors(root);
  checkedEntry(dirname(root), "directory");
  if (!lstatSync(root, { throwIfNoEntry: false })) {
    if (!create) return false;
    mkdirSync(root, { mode: 0o700 });
  }
  privateDir(root);
  return true;
}

const marker = ".ao-page-work";

function sameRun(path: string, original: Stats): boolean {
  if (!checkRoot(dirname(path)) || !lstatSync(path, { throwIfNoEntry: false })) return false;
  const now = privateDir(path);
  if (now.ino !== original.ino || now.dev !== original.dev ||
      checkedText(join(path, marker), 4096) !== path) throw new Error("Page work folder replaced");
  return true;
}

export async function makeWorkFolder(root: string): Promise<WorkFolder> {
  return makeWorkFolderSync(root);
}

export function makeWorkFolderSync(root: string): WorkFolder {
  checkRoot(root, true);
  const path = join(root, process.pid + "-" + randomUUID());
  mkdirSync(path, { mode: 0o700 });
  const original = privateDir(path);
  const profile = join(path, "profile");
  const home = join(path, "home");
  const tmp = join(path, "tmp");
  try {
    writeFileSync(join(path, marker), path, { flag: "wx", mode: 0o600 });
    for (const dir of [profile, home, tmp]) mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (checkRoot(root) && privateDir(path).ino === original.ino) rmSync(path, { recursive: true });
    throw error;
  }
  return {
    path, profile, home, tmp,
    removeSync() {
      if (sameRun(path, original)) rmSync(path, { recursive: true });
    },
  };
}

interface Processes {
  alive(pid: number): boolean;
  command(pid: number): string[];
  kill(pid: number): void;
}

// Darwin ps joins arguments with spaces. Preserve spaces in both paths while
// recognizing the trailing about:blank of a persistent Playwright context.
export function darwinBrowserArgs(executable: string, command: string): string[] {
  if (!command.startsWith(executable + " ")) return [];
  return [executable, ...command.slice(executable.length + 1).split(/ (?=--|about:blank$)/)];
}

const systemProcesses: Processes = {
  alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  },
  command(pid) {
    if (process.platform === "linux") {
      const dir = "/proc/" + pid;
      if (lstatSync(dir).uid !== process.getuid?.()) return [];
      const argv = readFileSync(join(dir, "cmdline"), "utf8").split("\0");
      argv[0] = readlinkSync(join(dir, "exe"));
      return argv;
    }
    if (process.platform !== "darwin") return [];
    const ps = (field: string) => execFileSync("/bin/ps", ["-ww", "-p", String(pid), "-o", field + "="],
      { encoding: "utf8" }).trim();
    if (ps("uid") !== String(process.getuid?.())) return [];
    return darwinBrowserArgs(ps("comm"), ps("command"));
  },
  kill(pid) { process.kill(pid, "SIGKILL"); },
};

function validPid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff && pid !== process.pid;
}

function stopOrphan(path: string, processes: Processes): boolean {
  try {
    const text = checkedText(join(path, "browser.pid"), 16).trim();
    const pid = Number(text);
    if (String(pid) !== text || !validPid(pid) || !processes.alive(pid)) return false;
    const profile = join(path, "profile");
    privateDir(profile);
    const [exe, ...args] = processes.command(pid);
    const profiles = args.filter((arg) => arg.startsWith("--user-data-dir"));
    const pipes = args.filter((arg) => arg.startsWith("--remote-debugging-pipe"));
    if (!exe || basename(exe) !== "chrome-headless-shell" ||
        pipes.length !== 1 || pipes[0] !== "--remote-debugging-pipe" ||
        profiles.length !== 1 || profiles[0] !== "--user-data-dir=" + profile) return false;
    processes.kill(pid);
    return true;
  } catch {
    // Missing pid, unreadable process or a browser that already exited.
    return false;
  }
}

const runName = /^([1-9]\d{0,9})-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function sweepPageWork(root: string, processes = systemProcesses): Promise<{ removed: number; killed: number }> {
  let removed = 0;
  let killed = 0;
  if (!checkRoot(root)) return { removed, killed };
  for (const name of readdirSync(root)) {
    const owner = Number(runName.exec(name)?.[1]);
    if (!validPid(owner) || processes.alive(owner)) continue;
    const path = join(root, name);
    let original: Stats;
    try {
      original = privateDir(path);
      if (!sameRun(path, original)) continue;
    } catch {
      continue; // Unmarked, replaced or unrelated directory.
    }
    if (stopOrphan(path, processes)) killed++;
    if (sameRun(path, original)) {
      rmSync(path, { recursive: true });
      removed++;
    }
  }
  return { removed, killed };
}
