/**
 * FR-1287: `ao import zotero --web … --dry-run` in a project that is not encrypted and whose rules require encryption
 * at rest (a rules file changed outside the program). The preview is refused as the import itself is, with the same
 * sentence and exit code, and Zotero's server is asked nothing by either. With no key saved both still end with the
 * key's sentence (the key is looked for first; reading it sends nothing).
 *
 * The command line runs IN this process (as in zotero.test.ts), against the stand-in Zotero as the global dispatcher,
 * with an in-memory password store: nothing here reaches a real host.
 */
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
// The command line has no undici of its own: the library's (the one its Web import uses) sets the global dispatcher.
import { getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "../../../../packages/library/node_modules/undici/index.js";
import { useMemorySecrets } from "../../../../packages/library/src/secrets-testing.js";
import { setSecret } from "../../../../packages/library/src/secrets.js";
import { FakeZotero, guardNetwork } from "../../../../packages/library/tests/zotero/fake-zotero.js";
import { run } from "../index.js";
import { hasEnvPassphrase } from "../prompt.js";

const PASS = "correct horse battery staple";
/** A recognisable key: looked for in every output. */
const KEY = "Zk3yRecognisableAbCdEf12";
const REFUSAL = "This project's rules do not allow that: Governance requires encryption at rest, but this project is not encrypted";
const NO_KEY = "No Zotero API key is saved on this computer, so nothing was imported from Zotero online. Save your key first.";
const REQUIRED = `identifiability:
  containsIdentifiable: false
encryption:
  atRest: required
captureMethods: [zotero_import]
processing:
  metadata_lookup: []
`;

let tmp: string;
let config: string;
let libPath: string;
let z: FakeZotero;
let secrets: { restore(): void };
let previous: Dispatcher;
let unguard: () => void;
let everything: string[];

beforeAll(() => {
  unguard = guardNetwork();
  // The command line reads AO_PASSPHRASE once per process (and removes it): this process is one run of it.
  process.env.AO_PASSPHRASE = PASS;
  hasEnvPassphrase();
});
afterAll(() => unguard());

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `ao` in this process with the environment the command line reads, capturing both streams. */
async function ao(args: string[]): Promise<Result> {
  let stdout = "";
  let stderr = "";
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((c: string | Uint8Array) => {
    stdout += String(c);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array) => {
    stderr += String(c);
    return true;
  }) as typeof process.stderr.write;
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries({ AO_CONFIG_DIR: config, AO_LIBRARY: libPath })) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const listeners = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
  process.exitCode = undefined;
  try {
    const code = await run(["node", "ao", ...args]);
    return { code, stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const sig of ["SIGINT", "SIGTERM"] as const) for (const l of process.listeners(sig)) if (!listeners[sig].includes(l)) process.removeListener(sig, l);
    process.exitCode = undefined;
    everything.push(stdout, stderr);
  }
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1287-cli-"));
  config = join(tmp, "config");
  libPath = join(tmp, "Lib");
  everything = [];
  z = new FakeZotero({ key: KEY });
  z.addItem("user:42", { itemType: "journalArticle", title: "One" });
  secrets = useMemorySecrets();
  await setSecret("zotero-api-key", z.key);
  previous = getGlobalDispatcher();
  setGlobalDispatcher(z.agent);
  const made = await ao(["--json", "library", "create", libPath, "--name", "Lib"]);
  expect(made.code, made.stderr).toBe(0);
});

afterEach(async () => {
  expect(z.requests.filter((r) => r.method !== "GET")).toEqual([]);
  for (const s of everything) expect(s).not.toContain(KEY);
  setGlobalDispatcher(previous);
  secrets.restore();
  await z.agent.close();
  await rm(tmp, { recursive: true, force: true });
});

/** A project made by the command line with allowing rules; `rules`, when given, are then put on disk over them. */
async function project(name: string, rules?: string): Promise<void> {
  const before = await rulesFiles();
  const made = await ao(["--json", "project", "create", name, "--not-identifiable", "--capture", "zotero_import"]);
  expect(made.code, made.stderr).toBe(0);
  const mine = (await rulesFiles()).filter((f) => !before.includes(f));
  expect(mine).toHaveLength(1);
  if (rules !== undefined) await writeFile(mine[0]!, rules);
}

async function rulesFiles(): Promise<string[]> {
  const out: string[] = [];
  for (const f of await readdir(libPath, { recursive: true })) {
    const p = join(libPath, f);
    if (p.endsWith("governance.yaml") && (await stat(p)).isFile()) out.push(p);
  }
  return out;
}

const preview = (name: string) => ao(["import", "zotero", "--web", "user:42", "--project", name, "--dry-run"]);
const start = (name: string) => ao(["import", "zotero", "--web", "user:42", "--project", name]);

describe("FR-1287: ao import zotero --web --dry-run and rules the project cannot meet", () => {
  it("the preview ends as the import does: exit 2, the same sentence, nothing printed, Zotero asked nothing", async () => {
    await project("Req", REQUIRED);
    const dry = await preview("Req");
    expect(z.requests).toEqual([]);
    const real = await start("Req");
    expect(z.requests).toEqual([]);
    expect([real.code, real.stdout]).toEqual([2, ""]);
    expect(real.stderr).toContain(REFUSAL);
    expect(dry).toEqual(real);
  });

  it("with no key saved both end with the key's sentence and exit 4, as before", async () => {
    await project("Req", REQUIRED);
    secrets.restore();
    secrets = useMemorySecrets();
    for (const r of [await preview("Req"), await start("Req")]) {
      expect([r.code, r.stdout]).toEqual([4, ""]);
      expect(r.stderr).toContain(NO_KEY);
      expect(r.stderr).not.toContain("rules");
    }
    expect(z.requests).toEqual([]);
  });

  it("an allowing project is previewed as before: a summary, and Zotero was asked", async () => {
    await project("Open");
    const dry = await preview("Open");
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.stdout).not.toBe("");
    expect(z.requests.length).toBe(3);
    expect(await readFile((await rulesFiles())[0]!, "utf8")).toContain("zotero_import");
  });
});
