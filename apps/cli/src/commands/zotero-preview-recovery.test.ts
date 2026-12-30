/**
 * FR-1314 (2): `ao import zotero --web … --dry-run` in a project that takes no change until an interrupted change is
 * settled. Today the preview prints a summary there (Zotero is asked with the saved key) and the import itself is
 * refused. Refusing the preview as the import is refused, with the same sentence and exit code, would put that sentence
 * where the summary stands, which is the owner's to decide (open decisions, G26 point 3); it is not built. The first
 * test holds today's output; the one marked as an expected failure says what the repair would have to do. With no key
 * saved both end with the key's sentence (the key is looked for first; reading it sends nothing).
 *
 * The command line runs IN this process (as in zotero.test.ts), against the stand-in Zotero as the global dispatcher,
 * with an in-memory password store: nothing here reaches a real host.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const NO_KEY = "No Zotero API key is saved on this computer, so nothing was imported from Zotero online. Save your key first.";
/** What a held project's refusal says on the command line (the library's own message, with the project's id). */
const held = (id: string) => `Project ${id} refuses changes until an interrupted change is resolved or its audit log is repaired. The library's integrity warnings say which, and what to do.`;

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
  tmp = await mkdtemp(join(tmpdir(), "ao-zpr-cli-"));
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

/** A project made by the command line; its id and folder. */
async function project(name: string): Promise<{ id: string; folder: string }> {
  const made = await ao(["--json", "project", "create", name, "--not-identifiable", "--capture", "zotero_import"]);
  expect(made.code, made.stderr).toBe(0);
  const p = JSON.parse(made.stdout) as { id: string; folder: string };
  return { id: p.id, folder: p.folder };
}

/**
 * Holds the project: the marker of a change that trashed an original and stopped before its audit entry, whose kept copy
 * is gone (as the service's test of FR-736). Each command opens the library, finds the marker and cannot undo the change.
 */
async function hold(p: { id: string; folder: string }): Promise<void> {
  const txn = "019a7000-0000-7000-8000-0000000000d1";
  const auditLines = (await readFile(join(libPath, p.folder, "audit", "0001.jsonl"), "utf8")).trim().split("\n").length;
  await mkdir(join(libPath, ".tmp"), { recursive: true });
  await writeFile(
    join(libPath, ".tmp", `txn-${txn}.json`),
    JSON.stringify({ formatVersion: 1, txn, projectId: p.id, projectFolder: p.folder, auditEvents: 1, auditSeqBefore: auditLines, entries: [{ kind: "trashed", from: `${p.folder}/kept.txt`, to: `.tmp/trash-${txn}-0`, ino: "1", birthtimeNs: "1" }] }),
  );
}

const preview = (name: string) => ao(["import", "zotero", "--web", "user:42", "--project", name, "--dry-run"]);
const start = (name: string) => ao(["import", "zotero", "--web", "user:42", "--project", name]);

describe("FR-1314 (2): today, until the owner has answered G26 (3): --dry-run in a held project prints a summary", () => {
  // When the repair is built this turns red and is taken out; the expected failure below then loses its mark.
  it("the preview asks Zotero, prints the summary and ends with exit 0; the import ends with exit 1 and the refusal", async () => {
    const p = await project("Held");
    await hold(p);
    const dry = await preview("Held");
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.stdout).not.toBe("");
    expect(dry.stderr).not.toContain("refuses changes");
    expect(z.requests.length).toBe(3);
    const real = await start("Held");
    expect([real.code, real.stdout]).toEqual([1, ""]);
    expect(real.stderr.split("\n").slice(1)).toEqual([held(p.id), ""]);
    expect(z.requests.length).toBe(3);
  });
});

describe("FR-1314 (2): ao import zotero --web --dry-run in a project with an unfinished recovery", () => {
  // Waits for the repair of FR-1314 (2): today the preview is not refused (Zotero is asked, a summary is shown).
  it.fails("the preview ends as the import does: exit 1, the same sentence, nothing printed, Zotero asked nothing", async () => {
    const p = await project("Held");
    await hold(p);
    const dry = await preview("Held");
    expect(z.requests).toEqual([]);
    const real = await start("Held");
    expect(z.requests).toEqual([]);
    expect([real.code, real.stdout]).toEqual([1, ""]);
    // The opening's warning of the change that could not be undone, then the refusal, and nothing else.
    const lines = real.stderr.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^Warning: Held: a change interrupted before it was audited could only be partly rolled back: /u);
    expect(lines.slice(1)).toEqual([held(p.id), ""]);
    expect(dry).toEqual(real);
  });

  it("with no key saved both end with the key's sentence and exit 4, as before", async () => {
    const p = await project("Held");
    await hold(p);
    secrets.restore();
    secrets = useMemorySecrets();
    for (const r of [await preview("Held"), await start("Held")]) {
      expect([r.code, r.stdout]).toEqual([4, ""]);
      expect(r.stderr).toContain(NO_KEY);
      expect(r.stderr).not.toContain("refuses changes");
    }
    expect(z.requests).toEqual([]);
  });

  it("a project that is not held is previewed as before: a summary, and Zotero was asked", async () => {
    await project("Open");
    const dry = await preview("Open");
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.stdout).not.toBe("");
    expect(z.requests.length).toBe(3);
  });
});
