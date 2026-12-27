import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync, type Stats,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { GONE, momentOf, myMoment, UNKNOWN } from "../../working-copies.js";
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

/** Holds exactly the folder's own path. Earlier versions of the app read it too: its name and text stay. */
const marker = ".ao-page-work";
/** The moment the process that made the folder was started (`momentOf`). */
const started = "started";
const browserPid = "browser.pid";
const folders = ["profile", "home", "tmp"];

/** The folders this run of the app made: the only ones that may carry its number and not be leftovers. */
const made = new Set<string>();

function sameRun(path: string, original: Stats): boolean {
  if (!checkRoot(dirname(path)) || !lstatSync(path, { throwIfNoEntry: false })) return false;
  const now = privateDir(path);
  if (now.ino !== original.ino || now.dev !== original.dev ||
      checkedText(join(path, marker), 4096) !== path) throw new Error("Page work folder replaced");
  return true;
}

/**
 * FR-999: what is private goes first and the marker last, so that the next sweep still knows a folder whose removal
 * stopped half way. An entry that is refused does not keep the others. A link is removed, never followed.
 */
function removeRun(path: string): void {
  const last = [browserPid, started, marker];
  const refused: unknown[] = [];
  for (const name of readdirSync(path)) {
    if (last.includes(name)) continue;
    try { rmSync(join(path, name), { recursive: true }); } catch (error) { refused.push(error); }
  }
  if (refused.length) throw refused[0];
  for (const name of last) rmSync(join(path, name), { recursive: true, force: true });
  rmSync(path, { recursive: true });
  made.delete(path);
}

export async function makeWorkFolder(root: string): Promise<WorkFolder> {
  return makeWorkFolderSync(root, await myMoment());
}

/** `moment`: when this process was started (`myMoment`). */
export function makeWorkFolderSync(root: string, moment: string): WorkFolder {
  checkRoot(root, true);
  const path = join(root, process.pid + "-" + randomUUID());
  made.add(path);
  mkdirSync(path, { mode: 0o700 });
  const original = privateDir(path);
  const profile = join(path, "profile");
  const home = join(path, "home");
  const tmp = join(path, "tmp");
  try {
    writeFileSync(join(path, marker), path, { flag: "wx", mode: 0o600 });
    writeFileSync(join(path, started), moment, { flag: "wx", mode: 0o600 });
    for (const dir of [profile, home, tmp]) mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (checkRoot(root) && privateDir(path).ino === original.ino) removeRun(path);
    throw error;
  }
  return {
    path, profile, home, tmp,
    removeSync() {
      if (sameRun(path, original)) removeRun(path);
    },
  };
}

interface Processes {
  alive(pid: number): boolean;
  /** When the program with this number was started, GONE or UNKNOWN (`momentOf`). */
  moment(pid: number): Promise<string>;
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
  moment: (pid) => momentOf(pid),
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
    const text = checkedText(join(path, browserPid), 16).trim();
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

/** Whether the run of the app that made the folder has ended. When the system or the folder does not say, it has not. */
async function runEnded(path: string, owner: number, processes: Processes): Promise<boolean> {
  if (made.has(path)) return false;
  const now = await processes.moment(owner);
  if (now === GONE) return true;
  let noted: string | undefined;
  try { noted = checkedText(join(path, started), 64); } catch { /* an older version, or a removal that stopped */ }
  // The number is in use. An earlier program had it when the moments differ. With the app's own number nothing need be
  // said: this run did not make the folder.
  if (now === UNKNOWN || !noted || !/^[0-9a-f]{12}$/.test(noted)) return owner === process.pid;
  return now !== noted;
}

/**
 * The folder found, still there and the app's own: by its marker or, without one, because nothing else is in it. A loss
 * of power can leave the marker empty: it says nothing then, as if it were missing.
 */
function ownRun(path: string, original: Stats): boolean {
  if (lstatSync(join(path, marker), { throwIfNoEntry: false })?.size) return sameRun(path, original);
  if (!checkRoot(dirname(path))) return false;
  const now = privateDir(path);
  if (now.ino !== original.ino || now.dev !== original.dev) return false;
  for (const name of readdirSync(path)) {
    if (folders.includes(name)) privateDir(join(path, name));
    else if ([browserPid, started, marker].includes(name)) checkedEntry(join(path, name), "file");
    else return false;
  }
  return true;
}

export async function sweepPageWork(root: string, processes = systemProcesses): Promise<{ removed: number; killed: number }> {
  let removed = 0;
  let killed = 0;
  if (!checkRoot(root)) return { removed, killed };
  for (const name of readdirSync(root)) {
    const owner = Number(runName.exec(name)?.[1]);
    if (!(owner <= 0x7fffffff)) continue;
    const path = join(root, name);
    try {
      const original = privateDir(path);
      if (!await runEnded(path, owner, processes) || !ownRun(path, original)) continue;
      if (stopOrphan(path, processes)) killed++;
      if (!ownRun(path, original)) continue;
      removeRun(path);
      removed++;
    } catch {
      // Replaced, unrelated, or not to be removed now: the next sweep looks again.
    }
  }
  return { removed, killed };
}
