/**
 * FR-1270: no test of this package may reach the machine's real password store through a command line it starts.
 * The command line has no switch for its store (and gets none: a production start cannot be turned to a weak store
 * when there is nothing to turn). A test that starts it as its own process therefore takes Node's arguments from
 * one helper, tests/ao-child.ts, which loads tests/memory-secrets.mts into the child before the entry point: a
 * store in memory, or, when the test asks for it, a computer without a store. This package's test set-up
 * (tests/test-setup.ts) guards only the test process itself.
 *
 * This reads source text, in the manner of apps/library-service/src/service-spawn-secrets.test.ts, and then shows
 * by behaviour, on the real entry point, that the helper's child has the memory store. Its limits:
 *  - It looks per file, not per start: a file that calls the helper once passes, whatever else it starts.
 *  - A start of the entry point spelled another way than the ones in HANDWRITTEN (single quotes, a joined path, a
 *    path handed in from elsewhere) is not seen.
 *  - A process started by other means than node:child_process is not seen.
 *  - The test files that start processes are listed here by name. A new one turns this test red until a person
 *    adds its name to the list; that is meant.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { ZOTERO_WEB_REASONS } from "@ao/library";
import { AO_ENTRY, aoNodeArgs } from "../tests/ao-child.js";

const SRC = fileURLToPath(new URL("./", import.meta.url));
const TESTS = fileURLToPath(new URL("../tests/", import.meta.url));
const NO_NETWORK = new URL("../tests/no-network.mts", import.meta.url).href;
const OS_BACKEND = new URL("../tests/os-backend.mts", import.meta.url).href;
const MEMORY_SECRETS = new URL("../tests/memory-secrets.mts", import.meta.url).href;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/u;
/** The entry point's file name, put together here so that this file does not name it as a file to start. */
const ENTRY_NAME = ["index", "ts"].join(".");
/** The module a test starts processes with. Put together, though this file holds it anyway (it starts some itself). */
const PROCESSES = ["node", "child_process"].join(":");
/** How a test would start the entry point by hand: the entry named as a file, or the loader written out. */
const HANDWRITTEN = [`apps/cli/src/${ENTRY_NAME}`, `new URL("./${ENTRY_NAME}"`, `new URL("../${ENTRY_NAME}"`, ['"--import"', '"tsx"'].join(", ")];
const HELPER_CALL = ["aoNodeArgs", "("].join("");
/** The loader's two arguments, put together so that this file does not write them out as a start by hand does. */
const LOADER = ["--import"].concat("tsx");

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (TEST_FILE.test(name)) out.push(path);
  }
}

/** Every test file under this package's src, as a path relative to it with "/". */
function testFiles(): string[] {
  const out: string[] = [];
  walk(SRC, out);
  return out.map((p) => relative(SRC, p).split(sep).join("/")).sort();
}

const readFile = (file: string): string => readFileSync(join(SRC, file), "utf8");

/** The test files that start processes. */
export function startersOf(files: string[] = testFiles(), read: (file: string) => string = readFile): string[] {
  return files.filter((f) => read(f).includes(PROCESSES));
}

/** Of `files`, those that do not call the helper or that start the entry point by hand, each with what is wrong. */
export function notThroughTheHelper(files: string[], read: (file: string) => string = readFile): Array<{ file: string; lacksHelper: boolean; byHand: string[] }> {
  return files
    .map((file) => ({ file, lacksHelper: !read(file).includes(HELPER_CALL), byHand: HANDWRITTEN.filter((h) => read(file).includes(h)) }))
    .filter((x) => x.lacksHelper || x.byHand.length > 0);
}

/**
 * Whether the helper's text hands Node the memory preload before the entry point: in the list the helper returns,
 * the preload's name stands, and stands before the entry's.
 */
export function preloadBeforeEntry(helper: string): boolean {
  const at = helper.indexOf("return [", helper.indexOf("export function aoNodeArgs"));
  if (at === -1 || !helper.includes('new URL("./memory-secrets.mts", import.meta.url)')) return false;
  const list = helper.slice(at, helper.indexOf("\n", at));
  const preload = list.indexOf("MEMORY_SECRETS");
  return preload !== -1 && preload < list.indexOf("AO_ENTRY");
}

/**
 * Whether `args`, as the helper returned them, load the memory preload first of ours (right after the loader, so
 * before every preload a test hands over) and end with the entry point `entry`.
 */
export function storeFirst(args: string[], memory: string, entry: string): boolean {
  return args[0] === "--import" && args[2] === "--import" && args[3] === memory && args.indexOf(memory) === args.lastIndexOf(memory) && args.at(-1) === entry && args.indexOf(entry) === args.length - 1;
}

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

describe("FR-1270: tests that start the command line hand it a password store in memory", () => {
  it("the test files are really scanned, and the ones that start processes are the five known ones", () => {
    const files = testFiles();
    expect(files.length).toBeGreaterThan(5);
    expect(files).toContain("cli-spawn-secrets.test.ts");
    // A new name here is added by a person, who has seen that the file starts the command line through the helper.
    expect(startersOf(files)).toEqual(["cli-spawn-secrets.test.ts", "cli.test.ts", "commands/zotero.test.ts", "lookup-cache-close.test.ts", "working-copy-notice.test.ts"]);
  });

  it("made-up texts: a file is a starter by the module it imports; one without the helper, or with a start by hand, is named", () => {
    const made: Record<string, string> = {
      "plain.test.ts": `import { run } from "./index.js";`,
      "good.test.ts": `import { spawn } from "${PROCESSES}";\nspawn(node, [...${HELPER_CALL}), "list"]);`,
      "noHelper.test.ts": `import { spawn } from "${PROCESSES}";\nspawn("git", ["status"]);`,
      "named.test.ts": `import { spawn } from "${PROCESSES}";\n${HELPER_CALL});\nconst E = join(ROOT, "${HANDWRITTEN[0]}");`,
      "beside.test.ts": `import { spawn } from "${PROCESSES}";\n${HELPER_CALL});\nconst E = fileURLToPath(${HANDWRITTEN[1]}, import.meta.url));`,
      "above.test.ts": `import { spawn } from "${PROCESSES}";\n${HELPER_CALL});\nconst E = fileURLToPath(${HANDWRITTEN[2]}, import.meta.url));`,
      "loader.test.ts": `import { spawn } from "${PROCESSES}";\n${HELPER_CALL});\nspawn(node, [${HANDWRITTEN[3]}, other]);`,
    };
    const read = (f: string): string => made[f]!;
    const starters = startersOf(Object.keys(made), read);
    expect(starters).toEqual(["good.test.ts", "noHelper.test.ts", "named.test.ts", "beside.test.ts", "above.test.ts", "loader.test.ts"]);
    expect(notThroughTheHelper(starters, read)).toEqual([
      { file: "noHelper.test.ts", lacksHelper: true, byHand: [] },
      { file: "named.test.ts", lacksHelper: false, byHand: [HANDWRITTEN[0]] },
      { file: "beside.test.ts", lacksHelper: false, byHand: [HANDWRITTEN[1]] },
      { file: "above.test.ts", lacksHelper: false, byHand: [HANDWRITTEN[2]] },
      { file: "loader.test.ts", lacksHelper: false, byHand: [HANDWRITTEN[3]] },
    ]);
  });

  it("made-up texts: the helper must hand over the memory preload, and before the entry point", () => {
    const head = `const MEMORY_SECRETS = new URL("./memory-secrets.mts", import.meta.url).href;\nexport function aoNodeArgs(...preloads: string[]): string[] {\n  return [`;
    const loader = HANDWRITTEN[3]!;
    expect(preloadBeforeEntry(`${head}${loader}, "--import", MEMORY_SECRETS, ...more, AO_ENTRY];\n}`)).toBe(true);
    expect(preloadBeforeEntry(`${head}${loader}, ...more, AO_ENTRY];\n}`)).toBe(false);
    expect(preloadBeforeEntry(`${head}${loader}, AO_ENTRY, "--import", MEMORY_SECRETS];\n}`)).toBe(false);
    expect(preloadBeforeEntry(`const MEMORY_SECRETS = "elsewhere";\nexport function aoNodeArgs() {\n  return ["--import", MEMORY_SECRETS, AO_ENTRY];\n}`)).toBe(false);
    expect(preloadBeforeEntry(`export const x = 1;`)).toBe(false);
  });

  it("every test file that starts processes calls the helper, and none starts the entry point by hand", () => {
    expect(notThroughTheHelper(startersOf())).toEqual([]);
  });

  it("the helper hands over the memory preload before the entry point; the preload holds the memory store and the computer without a store", () => {
    expect(preloadBeforeEntry(readFileSync(join(TESTS, "ao-child.ts"), "utf8"))).toBe(true);
    const preload = readFileSync(join(TESTS, "memory-secrets.mts"), "utf8");
    expect(preload).toContain("useMemorySecrets()");
    expect(preload).toContain("useNoSecretStore()");
    expect(preload).toContain('"none"');
  });

  it("made-up arguments: the memory preload stands first of ours, once, and the entry point last", () => {
    expect(storeFirst([...LOADER, "--import", "file:///m", "/e"], "file:///m", "/e")).toBe(true);
    expect(storeFirst([...LOADER, "--import", "file:///m", "--import", "file:///p", "/e"], "file:///m", "/e")).toBe(true);
    expect(storeFirst([...LOADER, "--import", "file:///p", "--import", "file:///m", "/e"], "file:///m", "/e")).toBe(false);
    expect(storeFirst([...LOADER, "/e"], "file:///m", "/e")).toBe(false);
    expect(storeFirst([...LOADER, "--import", "file:///p", "/e"], "file:///m", "/e")).toBe(false);
    expect(storeFirst([...LOADER, "--import", "file:///m", "/e", "--import", "file:///p"], "file:///m", "/e")).toBe(false);
  });

  it("what the helper returns: the memory preload first, with a test's own preloads and without any", () => {
    expect(aoNodeArgs()).toEqual([...LOADER, "--import", MEMORY_SECRETS, AO_ENTRY]);
    expect(storeFirst(aoNodeArgs(), MEMORY_SECRETS, AO_ENTRY)).toBe(true);
    expect(aoNodeArgs(NO_NETWORK, OS_BACKEND)).toEqual([...LOADER, "--import", MEMORY_SECRETS, "--import", NO_NETWORK, "--import", OS_BACKEND, AO_ENTRY]);
  });

  it("the preload that refuses the network for the reading runs does refuse it (by its text)", () => {
    const text = readFileSync(join(TESTS, "no-network.mts"), "utf8");
    expect(text).toContain(".disableNetConnect();");
    expect(text).toMatch(/^setGlobalDispatcher\(refuseAll\);$/mu);
    expect(text).not.toContain("enableNetConnect");
  });
});

describe("FR-1270, by behaviour: the command line started through the helper keeps its keys in memory", () => {
  const tmp = mkdtempSync(join(tmpdir(), "ao-cli-store-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("AO_") && k !== "NODE_OPTIONS" && k !== "INIT_CWD"));
  Object.assign(env, { AO_CONFIG_DIR: join(tmp, "config"), AO_LIBRARY: join(tmp, "Lib") });

  function ao(preloads: string[], args: string[], more: NodeJS.ProcessEnv = {}): Promise<Result> {
    const child = spawn(process.execPath, [...aoNodeArgs(...preloads), ...args], { env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
  }

  /** Every file under `dir`, read whole. */
  function filesUnder(dir: string): Buffer[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : e.isFile() ? [readFileSync(join(dir, e.name))] : []));
  }

  // Reading comes before writing: were the helper or the preload broken on a computer with a password store, the
  // reading runs fail (the first two end alike with the real store, whatever it holds) before anything is written
  // to it. No reading run can reach a host either (tests/no-network.mts, in `reading`, the only place that hands
  // the dry run over): a saved key would otherwise be sent with one. Nothing here deletes before the write: on
  // such a computer `secrets delete` would remove the person's key.
  it("no store → the refusal; the memory store, empty → \"save a key first\"; a saved key is gone with its process; the key is nowhere", async () => {
    const SECRET = "zk-MADE-UP-guard-of-fr1270-0001";
    const all: string[] = [];
    const run = async (preloads: string[], args: string[], more: NodeJS.ProcessEnv = {}): Promise<Result> => {
      const r = await ao(preloads, args, more);
      all.push(r.stdout, r.stderr);
      return r;
    };
    // Before any start: the helper's arguments as they are now, with and without a preload of the test's own.
    expect(storeFirst(aoNodeArgs(), MEMORY_SECRETS, AO_ENTRY)).toBe(true);
    expect(storeFirst(aoNodeArgs(NO_NETWORK), MEMORY_SECRETS, AO_ENTRY)).toBe(true);
    const created = await run([], ["library", "create", join(tmp, "Lib"), "--name", "Lib"]);
    expect(created.code, created.stderr).toBe(0);
    const project = await run([], ["project", "create", "Keys", "--not-identifiable"]);
    expect(project.code, project.stderr).toBe(0);

    const reading = (more: NodeJS.ProcessEnv = {}, ...preloads: string[]): Promise<Result> => run([NO_NETWORK, ...preloads], ["import", "zotero", "--project", "Keys", "--web", "user:42", "--dry-run"], more);
    const noStore = await reading({ AO_TEST_SECRET_STORE: "none" });
    expect(noStore.code, noStore.stderr).toBe(1);
    expect(noStore.stderr).toContain(ZOTERO_WEB_REASONS.noStore);
    const empty = await reading();
    expect(empty.code, empty.stderr).toBe(4);
    expect(empty.stderr).toContain(ZOTERO_WEB_REASONS.noKey);
    expect(empty.stderr).toContain("ao secrets set zotero-api-key");

    // A store nobody chose: any other value of the test's variable, the empty one too, ends the child in the
    // preload, before the program runs (the sentence is the preload's own; the program never names the variable).
    for (const other of ["keyring", ""]) {
      const refused = await reading({ AO_TEST_SECRET_STORE: other });
      expect(refused.code, other).toBe(1);
      expect(refused.stdout, other).toBe("");
      expect(refused.stderr, other).toContain("AO_TEST_SECRET_STORE may only be");
    }

    // The child's code puts the OS backend back (tests/os-backend.mts, loaded after the memory preload): it finds
    // "no store", and it was the keyring's stand-in that refused, not this machine's lack of a store.
    const mark = join(tmp, "keyring-reached");
    const osBackend = await reading({ AO_TEST_KEYRING_MARK: mark }, OS_BACKEND);
    expect(osBackend.code, osBackend.stderr).toBe(1);
    expect(osBackend.stderr).toContain(ZOTERO_WEB_REASONS.noStore);
    expect(Number(readFileSync(mark, "utf8"))).toBeGreaterThan(0);

    // Only now a write: it goes to the child's memory and is gone with the child.
    const saved = await run([], ["--json", "secrets", "set", "zotero-api-key"], { AO_ZOTERO_API_KEY: SECRET });
    expect(saved.code, saved.stderr).toBe(0);
    expect(JSON.parse(saved.stdout)).toEqual({ name: "zotero-api-key", saved: true });
    const removed = await run([], ["--json", "secrets", "delete", "zotero-api-key"]);
    expect(removed.code, removed.stderr).toBe(0);
    expect(JSON.parse(removed.stdout)).toEqual({ name: "zotero-api-key", removed: false });

    expect(all.some((text) => text.includes(SECRET))).toBe(false);
    expect(filesUnder(tmp).some((bytes) => bytes.includes(SECRET))).toBe(false);
  }, 300_000); // nine starts of the command line, each a few seconds, far more on a loaded machine
});
