import { accessSync, closeSync, constants, lstatSync, openSync, readFileSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const PAGE_BROWSER_VERSION = "158.0.8127.107";

export interface BrowserFound {
  executable: string;
  version: string;
  folder: string;
  source: "managed" | "override";
}

/** lstat the path from the top down, before traversing any component. */
export function checkAncestors(path: string): void {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("Invalid browser path");
  const parent = dirname(path);
  if (parent === path) return;
  checkAncestors(parent);
  const stat = lstatSync(parent);
  // Darwin's system-owned aliases are also used by os.tmpdir().
  if (process.platform === "darwin" && stat.uid === 0 && (parent === "/var" || parent === "/tmp")) return;
  if (!stat.isDirectory() || (stat.uid !== lstatSync("/").uid && stat.uid !== process.getuid?.()) ||
      ((stat.mode & 0o022) && !(stat.mode & 0o1000))) throw new Error("Unsafe browser parent");
}

export function checkedEntry(path: string, kind: "directory" | "file"): Stats {
  const stat = lstatSync(path);
  if (stat.uid !== process.getuid?.() || (stat.mode & 0o022) ||
      (kind === "directory" ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
    throw new Error("Unsafe browser entry");
  }
  return stat;
}

export function checkedText(path: string, maxBytes: number): string {
  if (checkedEntry(path, "file").size > maxBytes) throw new Error("Oversized browser metadata");
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

function executableFile(path: string): void {
  checkedEntry(path, "file");
  accessSync(path, constants.X_OK);
}

export function findBrowser(toolsDir: string, env: NodeJS.ProcessEnv): BrowserFound | undefined {
  const override = env.AO_PAGE_BROWSER_BIN;
  if (override !== undefined) {
    checkAncestors(override);
    executableFile(override);
    return { executable: override, folder: dirname(override), source: "override", version: "unknown" };
  }

  const suffix = process.platform === "darwin" && process.arch === "arm64" ? "mac-arm64"
    : process.platform === "linux" && process.arch === "x64" ? "linux64" : undefined;
  if (!suffix) return undefined;
  const folder = join(toolsDir, "page-browser");
  checkAncestors(toolsDir);
  if (!lstatSync(toolsDir, { throwIfNoEntry: false })) return undefined;
  checkedEntry(toolsDir, "directory");
  if (!lstatSync(folder, { throwIfNoEntry: false })) return undefined;
  checkedEntry(folder, "directory");
  const marker = join(folder, ".installed.json");
  const info = JSON.parse(checkedText(marker, 4096));
  if (info?.component !== "page-browser" || typeof info.version !== "string" || !/^\d+(\.\d+){3}$/.test(info.version)) {
    throw new Error("Invalid browser version");
  }
  const dir = join(folder, "browser", "chrome-headless-shell-" + suffix);
  checkedEntry(dirname(dir), "directory");
  checkedEntry(dir, "directory");
  const executable = join(dir, "chrome-headless-shell");
  executableFile(executable);
  return { executable, folder, version: info.version, source: "managed" };
}

/** Discovery only. Launchers must use checkBrowserBeforeStart for the manifest check. */
export async function locateBrowser(toolsDir: string, env: NodeJS.ProcessEnv): Promise<BrowserFound | undefined> {
  try {
    return findBrowser(toolsDir, env);
  } catch {
    return undefined;
  }
}
