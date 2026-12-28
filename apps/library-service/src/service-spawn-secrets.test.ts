/**
 * FR-1224 (2): a unit test that starts the real service as a separate process must hand it the memory store for
 * keys. This package's test set-up guards only the test process itself; a spawned `main.ts` reads its own
 * environment, and without `AO_SECRETS=memory` it keeps the machine's own password store in use. The switch is
 * looked at only when NODE_ENV is exactly "test" (packages/library/src/secrets.ts), so both must be written out.
 *
 * This reads source text, in the manner of packages/library/src/import/test-switches-callers.test.ts. Its limit:
 * it looks per file, not per spawn. A file that holds the pair once passes even when another spawn in it goes
 * without (zotero-test-switches.test.ts starts three services outside test mode on purpose: it is the test of the
 * rule itself). That the pair works on the real entry point is shown there, by behaviour.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("./", import.meta.url));
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/u;
/** The entry point's file name, put together here so that this file does not name it as a file to start. */
const ENTRY_NAME = ["main", "ts"].join(".");
/** How a test names the entry point as a file to start: next to itself, or from the package's folder. */
const STARTS = [`new URL("./${ENTRY_NAME}"`, `"src/${ENTRY_NAME}"`];
const REQUIRED = ['AO_SECRETS: "memory"', 'NODE_ENV: "test"'];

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

/** The test files that name the entry point as a file to start. */
export function startersOf(files: string[] = testFiles(), read: (file: string) => string = readFile): string[] {
  return files.filter((f) => STARTS.some((s) => read(f).includes(s)));
}

/** Of `files`, those whose text lacks one of the two entries, each with what it lacks. */
export function withoutTheSwitch(files: string[], read: (file: string) => string = readFile): Array<{ file: string; lacks: string[] }> {
  return files.map((file) => ({ file, lacks: REQUIRED.filter((r) => !read(file).includes(r)) })).filter((x) => x.lacks.length > 0);
}

describe("FR-1224 (2): tests that start the real service hand it the memory store for keys", () => {
  it("the test files are really scanned, and the ones that start the service are found", () => {
    const files = testFiles();
    expect(files.length).toBeGreaterThan(50);
    expect(files).toContain("service-spawn-secrets.test.ts");
    expect(startersOf(files)).toEqual(["citation-drain.test.ts", "main.test.ts", "open-library.test.ts", "server.test.ts", "source-stops.test.ts", "zotero-test-switches.test.ts"]);
  });

  it("a made-up path of the entry point (an argv handed to a function) is not a start, and this file is not one", () => {
    const made = { "a.test.ts": `argv: ["/usr/bin/node", "/x/${ENTRY_NAME}"]`, "b.test.ts": `// as ${ENTRY_NAME} does at a start`, "c.test.ts": `spawn(node, ["${STARTS[1]!.slice(1, -1)}"])`, "d.test.ts": `${STARTS[0]}, import.meta.url)` };
    expect(startersOf(Object.keys(made), (f) => made[f as keyof typeof made])).toEqual(["c.test.ts", "d.test.ts"]);
    expect(startersOf(["service-spawn-secrets.test.ts"])).toEqual([]);
  });

  it("a file is named when it lacks either entry, with what it lacks", () => {
    const made: Record<string, string> = {
      both: `env: { NODE_ENV: "test", AO_SECRETS: "memory" }`,
      noMode: `env: { AO_SECRETS: "memory" }`,
      noStore: `env: { NODE_ENV: "test" }`,
      otherValue: `env: { NODE_ENV: "test", AO_SECRETS: "keyring" }`,
      neither: `env: { ...process.env }`,
    };
    expect(withoutTheSwitch(Object.keys(made), (f) => made[f]!)).toEqual([
      { file: "noMode", lacks: ['NODE_ENV: "test"'] },
      { file: "noStore", lacks: ['AO_SECRETS: "memory"'] },
      { file: "otherValue", lacks: ['AO_SECRETS: "memory"'] },
      { file: "neither", lacks: ['AO_SECRETS: "memory"', 'NODE_ENV: "test"'] },
    ]);
  });

  it("every test file that starts the service writes out both NODE_ENV: \"test\" and AO_SECRETS: \"memory\"", () => {
    expect(withoutTheSwitch(startersOf())).toEqual([]);
  });
});
