// Smoke-only instrumentation. The service preloader observes the spawn. The helper
// inherits no preload, so after a normal render we also test a disposable copy of
// each entry point under its own permissions, using a second, cold style.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { appendFileSync, copyFileSync, fstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMainThread, resourceLimits, workerData } from "node:worker_threads";

const envFor = (parent) => ({ LANG: "C.UTF-8", TZ: "UTC", AO_HELPER_PARENT: String(parent) });
const flagsFor = (app) => [
  "--permission", "--allow-fs-read=" + app, "--allow-worker",
  "--disable-warning=SecurityWarning", "--disallow-code-generation-from-strings",
];
const files = (app) => [
  join(app, "workers", "helper-host.mjs"),
  join(app, "workers", "citation-sandbox-worker.mjs"),
];

export function observeCitations(app, report) {
  // Node can forward this variable to a child even with a replacement env.
  process.env.NODE_V8_COVERAGE = join(app, "..", "parent-coverage");
  const [host, worker] = files(app);
  const posix = process.platform === "linux" || process.platform === "darwin";
  // Establish that the service received the two harmless descriptors before
  // checking that neither helper thread can see them.
  if (posix) for (const fd of [142, 145]) fstatSync(fd);
  const program = posix ? join(app, "ao-job-launcher") : process.execPath;
  const prefix = posix ? ["--helper", String(process.pid), process.execPath] : [];
  const expected = [...prefix, ...flagsFor(app), host, "cite", worker, "512", join(app, "package.json")];
  const spawn = childProcess.spawn;
  childProcess.spawn = function (file, args, opts) {
    if (!Array.isArray(args) || !args.includes(host)) return spawn.apply(this, arguments);
    const correct = file === program && isDeepStrictEqual(args, expected) &&
      opts?.cwd === join(app, "workers") && opts.windowsHide && !opts.detached && !opts.shell &&
      isDeepStrictEqual(opts.stdio, Array(posix ? 4 : 3).fill("pipe")) &&
      isDeepStrictEqual({ ...opts.env }, { ...envFor(process.pid), NODE_V8_COVERAGE: undefined });
    if (!correct) {
      process.stderr.write("AO_GUARD_DENIED citation launch options\n");
      throw new Error("unexpected citation launch options");
    }
    const child = spawn.apply(this, arguments);
    appendFileSync(report, child.pid + "\n");
    return child;
  };
}

export function instrument(app, parent) {
  const probe = join(app, "workers", "citation-smoke.mjs");
  const scripts = files(app).map((path) => [path, readFileSync(path, "utf8")]);
  copyFileSync(import.meta.filename, probe);
  const prefix = `import { verify as __aoVerify } from "./citation-smoke.mjs"; __aoVerify(${JSON.stringify(app)}, ${parent});\n`;
  for (const [path, code] of scripts) writeFileSync(path, prefix + code);
  return () => {
    for (const [path, code] of scripts) writeFileSync(path, code);
    unlinkSync(probe);
  };
}

// Run inside the actual restricted processes before the smoke copies can render.
export function verify(app, parent) {
  assert.equal(process.ppid, parent);
  assert.equal(process.cwd(), join(app, "workers"));
  assert.ok(isDeepStrictEqual({ ...process.env }, envFor(parent)));
  const anchor = join(app, "package.json");
  if (isMainThread) {
    assert.deepEqual(process.execArgv, flagsFor(app));
    const [host, worker] = files(app);
    assert.deepEqual(process.argv, [process.execPath, host, "cite", worker, "512", anchor]);
  } else {
    assert.equal(workerData.citeprocFrom, anchor);
    assert.equal(resourceLimits.maxOldGenerationSizeMb, 512);
  }
  const citeproc = createRequire(anchor).resolve("citeproc");
  assert.ok(citeproc.startsWith(join(app, "node_modules", "citeproc") + sep));
  readFileSync(citeproc);
  const denied = { code: "ERR_ACCESS_DENIED" };
  assert.throws(() => readFileSync(join(app, "..", "guard", "guard.mjs")), denied);
  assert.throws(() => writeFileSync(join(app, "unexpected-write"), "", { flag: "wx" }), denied);
  assert.throws(() => childProcess.spawnSync(process.execPath, ["--version"]), denied);
  assert.throws(() => process.dlopen({}, anchor), { code: "ERR_DLOPEN_DISABLED" });
  assert.throws(() => new Function("return 1"), EvalError);
  for (const fd of [142, 145]) assert.throws(() => fstatSync(fd), { code: "EBADF" });
}
