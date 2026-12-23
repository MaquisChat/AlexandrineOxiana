// Smoke-only instrumentation. The service preloader observes the spawn. The helper
// inherits no preload, so we also test disposable copies of the host and the
// selected worker under their own permissions.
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
function entryPoints(app, kind) {
  assert.ok(kind === "cite" || kind === "strip");
  const host = join(app, "workers", "helper-host.mjs");
  const worker = join(app, "workers", kind === "cite" ? "citation-sandbox-worker.mjs" : "html-strip-worker.mjs");
  return { host, worker, args: [host, kind, worker, "512", ...(kind === "cite" ? [join(app, "package.json")] : [])] };
}

export function observeCitations(app, report) {
  // Node can forward this variable to a child even with a replacement env.
  process.env.NODE_V8_COVERAGE = join(app, "..", "parent-coverage");
  const { host, args: cite } = entryPoints(app, "cite");
  const { args: strip } = entryPoints(app, "strip");
  const posix = process.platform === "linux" || process.platform === "darwin";
  // Establish that the service received the two harmless descriptors before
  // checking that neither helper thread can see them.
  if (posix) for (const fd of [142, 145]) fstatSync(fd);
  const program = posix ? join(app, "ao-job-launcher") : process.execPath;
  const prefix = posix ? ["--helper", String(process.pid), process.execPath] : [];
  const expectedCite = [...prefix, ...flagsFor(app), ...cite];
  const expectedStrip = [...prefix, ...flagsFor(app), ...strip];
  const spawn = childProcess.spawn;
  childProcess.spawn = function (file, args, opts) {
    if (!Array.isArray(args) || !args.includes(host)) return spawn.apply(this, arguments);
    const cleaning = isDeepStrictEqual(args, expectedStrip);
    const correct = file === program && (cleaning || isDeepStrictEqual(args, expectedCite)) &&
      opts?.cwd === join(app, "workers") && opts.windowsHide === true && opts.detached === false && opts.shell === false &&
      isDeepStrictEqual(opts.stdio, Array(posix ? 4 : 3).fill("pipe")) &&
      isDeepStrictEqual({ ...opts.env }, { ...envFor(process.pid), NODE_V8_COVERAGE: undefined });
    if (!correct) {
      process.stderr.write("AO_GUARD_DENIED citation launch options\n");
      throw new Error("unexpected citation launch options");
    }
    const child = spawn.apply(this, arguments);
    if (child.pid) appendFileSync(cleaning ? report + ".strip" : report, child.pid + "\n");
    return child;
  };
}

export function instrument(app, parent, kind = "cite") {
  const { host, worker } = entryPoints(app, kind);
  const probe = join(app, "workers", "citation-smoke.mjs");
  const scripts = [host, worker].map((path) => [path, readFileSync(path, "utf8")]);
  copyFileSync(import.meta.filename, probe);
  const prefix = `import { verify as __aoVerify } from "./citation-smoke.mjs"; __aoVerify(${JSON.stringify(app)}, ${parent}, ${JSON.stringify(kind)});\n`;
  for (const [path, code] of scripts) writeFileSync(path, prefix + code);
  return () => {
    for (const [path, code] of scripts) writeFileSync(path, code);
    unlinkSync(probe);
  };
}

// Run inside the actual restricted processes before the smoke copies can render.
export function verify(app, parent, kind) {
  const { args } = entryPoints(app, kind);
  assert.equal(process.ppid, parent);
  assert.equal(process.cwd(), join(app, "workers"));
  assert.ok(isDeepStrictEqual({ ...process.env }, envFor(parent)));
  const anchor = join(app, "package.json");
  if (isMainThread) {
    assert.deepEqual(process.execArgv, flagsFor(app));
    assert.deepEqual(process.argv, [process.execPath, ...args]);
  } else {
    assert.equal(resourceLimits.maxOldGenerationSizeMb, 512);
    if (kind === "cite") {
      assert.deepEqual(Object.keys(workerData).sort(), ["citeprocFrom", "styleXml"]);
      assert.equal(typeof workerData.styleXml, "string");
      assert.equal(workerData.citeprocFrom, anchor);
    } else {
      assert.deepEqual(Object.keys(workerData), ["html"]);
      assert.equal(typeof workerData.html, "string");
    }
  }
  if (kind === "cite") {
    const citeproc = createRequire(anchor).resolve("citeproc");
    assert.ok(citeproc.startsWith(join(app, "node_modules", "citeproc") + sep));
    readFileSync(citeproc);
  }
  const denied = { code: "ERR_ACCESS_DENIED" };
  assert.throws(() => readFileSync(join(app, "..", "guard", "guard.mjs")), denied);
  assert.throws(() => writeFileSync(join(app, "unexpected-write"), "", { flag: "wx" }), denied);
  assert.throws(() => childProcess.spawnSync(process.execPath, ["--version"]), denied);
  assert.throws(() => process.dlopen({}, anchor), { code: "ERR_DLOPEN_DISABLED" });
  assert.throws(() => new Function("return 1"), EvalError);
  for (const fd of [142, 145]) assert.throws(() => fstatSync(fd), { code: "EBADF" });
}
