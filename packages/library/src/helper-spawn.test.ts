import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Helper, startHelper } from "./helper-process.js";
import { ResourceMissingError, sourceResolver, useResolverForTests } from "./resources.js";

const sandbox = new ResourceMissingError("the citation style sandbox");
const STYLE = { encoding: "l1" as const, length: 4, chunks: () => [Buffer.from("demo")] };
let dir: string;
let host: string;
let helper: Helper | undefined;
const source = sourceResolver();

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "process 中文 ")));
  host = join(dir, "fixture.mjs");
  useResolverForTests({
    ...source, helperHostUrl: () => pathToFileURL(host),
    helperReadRoots: () => [...source.helperReadRoots("cite"), dir],
  });
});
afterEach(async () => {
  helper?.kill();
  await helper?.exited;
  helper = undefined;
  useResolverForTests(undefined);
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("checks the host and worker before spawn and keeps the installation sentence", () => {
  expect(() => startHelper(512)).toThrowError(sandbox);
  useResolverForTests({
    ...source, helperHostUrl: () => new URL(import.meta.url), sandboxWorkerUrl: () => pathToFileURL(host),
  });
  expect(() => startHelper(512)).toThrowError(sandbox);
});

it.skipIf(process.platform === "win32")("distinguishes a missing launcher from an actual no-PID spawn failure", async () => {
  useResolverForTests({ ...source, helperHostUrl: () => new URL(import.meta.url), jobLauncherPath: () => host });
  expect(() => startHelper(512)).toThrowError(sandbox);
  writeFileSync(host, "", { mode: 0o600 });
  helper = startHelper(512);
  expect(helper.pid).toBeUndefined();
  await expect(helper.request("style", STYLE)).rejects.toMatchObject({ reason: "resources" });
  await helper.exited;
});

it("runs the real launcher with just the expected environment, flags and arguments", async () => {
  const locale = ["LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_COLLATE", "LC_MESSAGES", "LC_TIME", "LC_NUMERIC", "LC_MONETARY", "TZ"];
  for (const key of locale) vi.stubEnv(key, key === "TZ" ? "UTC" : "C");
  for (const key of ["NODE_PATH", "NODE_V8_COVERAGE", "LC_SECRET", "PRIVATE_TOKEN", "NODE_OPTIONS"]) {
    vi.stubEnv(key, join(dir, "unwanted"));
  }
  const allowed = [...locale, "AO_HELPER_PARENT"];
  if (process.platform === "win32") for (const key of ["SYSTEMROOT", "WINDIR"]) {
    if (process.env[key] !== undefined) allowed.push(key);
  }
  const expected = [
    "--permission", ...[...source.helperReadRoots("cite"), dir].map((p) => "--allow-fs-read=" + p),
    "--allow-worker", "--disable-warning=SecurityWarning", "--disallow-code-generation-from-strings",
  ];
  const argv = [process.execPath, host, "cite", realpathSync(source.sandboxWorkerUrl()), "117.5", source.citeprocRequireFrom()];
  writeFileSync(host, `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    import { readFileSync } from "node:fs";
    assert.deepEqual(process.argv, ${JSON.stringify(argv)});
    assert.deepEqual(process.execArgv, ${JSON.stringify(expected)});
    assert.equal(process.cwd(), ${JSON.stringify(dir)});
    assert.deepEqual(Object.keys(process.env).sort(), ${JSON.stringify(allowed.sort())});
    assert.equal(process.env.AO_HELPER_PARENT, "${process.pid}");
    assert.equal(process.env.TZ, "UTC");
    assert.equal(process.env.LC_CTYPE, "C");
    assert.equal(process.ppid, ${process.pid});
    assert.equal(typeof createRequire(process.argv[5])("citeproc").Engine, "function");
    assert.throws(() => readFileSync(process.execPath), {code:"ERR_ACCESS_DENIED"});
    assert.throws(() => new Function("return 0"), EvalError);
    for (const scope of ["fs.write", "child", "addons", "wasi"]) assert.equal(process.permission.has(scope), false);
    process.stderr.write("x".repeat(1024 * 1024), () => process.stdout.write("1 cite 0 hello none 0\\n"));
    let input = "";
    process.stdin.on("data", (chunk) => {
      input += chunk;
      if (input.endsWith("demo")) process.stdout.write("1 cite 1 ready none 0\\n");
    });
  `);
  helper = startHelper(117.5);
  expect(helper.pid).toBeGreaterThan(1);
  expect(await helper.request("style", STYLE)).toEqual({ id: 1, op: "ready" });
  helper.unref();
  helper.kill();
  await helper.exited;
  expect(helper.dead).toBe(true);
});
