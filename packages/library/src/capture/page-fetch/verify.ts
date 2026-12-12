import { createHash } from "node:crypto";
import { constants, lstatSync, readdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { checkedEntry, checkedText, findBrowser, PAGE_BROWSER_VERSION, type BrowserFound } from "./locate.js";

export type BrowserCheck =
  | { ok: true; found: BrowserFound }
  | { ok: false; code: "not-installed" | "outdated" | "changed" };

async function sha256(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest("hex");
  } finally {
    await file.close();
  }
}

async function matchesManifest(found: BrowserFound): Promise<boolean> {
  const { folder, executable } = found;
  const manifest = JSON.parse(checkedText(join(folder, "files.json"), 4 * 1024 * 1024));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return false;
  const pending = new Map(Object.entries(manifest));
  const entries = readdirSync(folder);
  if (entries.some((name) => ![".installed.json", "files.json", "browser"].includes(name))) return false;

  // Walk disk entries only. A path from the manifest is never opened.
  async function visit(relative: string): Promise<boolean> {
    const path = join(folder, relative);
    if (lstatSync(path).isDirectory()) {
      checkedEntry(path, "directory");
      const names = readdirSync(path);
      if (!names.length) return false;
      for (const name of names) {
        if (!await visit(relative + "/" + name)) return false;
      }
      return true;
    }
    const file = checkedEntry(path, "file");
    const entry = pending.get(relative);
    if (!entry || typeof entry !== "object" || !("size" in entry) || entry.size !== file.size ||
        !("sha256" in entry) || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) return false;
    pending.delete(relative);
    if (path === executable || /\.(dylib|so(\.\d+)*)$/i.test(path)) return (await sha256(path)) === entry.sha256;
    return true;
  }
  return await visit("browser") && pending.size === 0;
}

export async function checkBrowserBeforeStart(toolsDir: string, env: NodeJS.ProcessEnv): Promise<BrowserCheck> {
  try {
    const found = findBrowser(toolsDir, env);
    if (!found) return { ok: false, code: "not-installed" };
    if (found.source === "override") return { ok: true, found };
    if (found.version !== PAGE_BROWSER_VERSION) return { ok: false, code: "outdated" };
    if (await matchesManifest(found)) return { ok: true, found };
  } catch {
    // Invalid metadata, unsafe paths, unreadable entries and interrupted swaps all fail closed.
    if (env.AO_PAGE_BROWSER_BIN !== undefined) return { ok: false, code: "not-installed" };
  }
  return { ok: false, code: "changed" };
}
