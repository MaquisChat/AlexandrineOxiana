import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { clockOffset, isVitestWorker, shiftedDate } from "./clock-shift.mjs";

const script = fileURLToPath(new URL("./clock-shift.mjs", import.meta.url));
const RealDate = globalThis.Date;

/** Runs `code` in a fresh Node with the clock shift preloaded and `env` added; returns its standard output. */
function run(code, env) {
  const base = { ...process.env };
  delete base.AO_CLOCK_AT;
  delete base.AO_CLOCK_OFFSET_MS;
  // Loaded through NODE_OPTIONS, as in a test run, so that the process's own children load it too.
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...base, NODE_OPTIONS: `--import ${script}`, ...env }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test("a shifted Date reads the shifted clock with no argument and is the real Date otherwise", () => {
  const offset = Date.parse("2026-12-31T23:59:57Z") - RealDate.now();
  const D = shiftedDate(RealDate, offset);
  const now = D.now();
  assert.ok(Math.abs(now - Date.parse("2026-12-31T23:59:57Z")) < 1_000);
  assert.ok(Math.abs(new D().getTime() - now) < 1_000);
  assert.match(D(), / (2026|2027) /);
  assert.equal(new D(0).getTime(), 0);
  assert.equal(new D("2020-02-29T12:00:00Z").toISOString(), "2020-02-29T12:00:00.000Z");
  assert.equal(new D(2020, 1, 29).getDate(), 29);
  assert.equal(D.UTC(2020, 0, 1), RealDate.UTC(2020, 0, 1));
  assert.equal(D.parse("2020-01-01T00:00:00Z"), RealDate.parse("2020-01-01T00:00:00Z"));
  assert.ok(new D() instanceof RealDate);
  assert.ok(new RealDate() instanceof D);
  assert.equal(D.prototype, RealDate.prototype);
  class Sub extends D {}
  const s = new Sub(5);
  assert.ok(s instanceof Sub && s instanceof RealDate);
  assert.equal(s.getTime(), 5);
});

test("a Vitest worker starts afresh at the instant; any other process keeps an inherited offset", () => {
  const at = "2026-01-31T12:00:00Z";
  assert.equal(clockOffset({ at, inherited: undefined, worker: false, realNow: 1_000 }), Date.parse(at) - 1_000);
  assert.equal(clockOffset({ at, inherited: "42", worker: false, realNow: 1_000 }), 42);
  assert.equal(clockOffset({ at, inherited: "42", worker: true, realNow: 1_000 }), Date.parse(at) - 1_000);
  assert.throws(() => clockOffset({ at: "not a time", inherited: undefined, worker: true, realNow: 0 }), /AO_CLOCK_AT is not a time/);
  assert.equal(isVitestWorker(["node", "/x/node_modules/tinypool/dist/entry/process.js"], true), true);
  assert.equal(isVitestWorker(["node", "/x/node_modules/vitest/vitest.mjs"], true), false);
  assert.equal(isVitestWorker(["node", "/x/cli.js"], false), true);
});

test("preloaded with AO_CLOCK_AT unset, it changes nothing", () => {
  const out = run("console.log(JSON.stringify({ name: Date.name, now: Date.now(), env: process.env.AO_CLOCK_OFFSET_MS ?? null, native: Function.prototype.toString.call(Date).includes('[native code]') }))", {});
  const got = JSON.parse(out);
  assert.equal(got.env, null);
  assert.equal(got.native, true);
  assert.ok(Math.abs(got.now - RealDate.now()) < 60_000);
  const empty = JSON.parse(run("console.log(JSON.stringify({ native: Function.prototype.toString.call(Date).includes('[native code]') }))", { AO_CLOCK_AT: "" }));
  assert.equal(empty.native, true);
});

test("preloaded with AO_CLOCK_AT set, the process's clock starts there and its children keep the same clock", () => {
  const code = [
    "import { spawnSync } from 'node:child_process';",
    "const before = Date.now();",
    "const child = spawnSync(process.execPath, ['-e', 'console.log(Date.now())'], { encoding: 'utf8' }).stdout.trim();",
    "console.log(JSON.stringify({ now: before, iso: new Date().toISOString(), local: new Date().getDate(), child: Number(child), epoch: new Date(0).toISOString() }));",
  ].join("\n");
  const got = JSON.parse(run(code, { AO_CLOCK_AT: "2026-03-08T07:59:57Z", TZ: "America/Chicago" }));
  assert.ok(got.now >= Date.parse("2026-03-08T07:59:57Z") && got.now < Date.parse("2026-03-08T08:00:30Z"), got.iso);
  assert.equal(got.local, 8);
  assert.ok(got.child >= got.now && got.child < got.now + 30_000);
  assert.equal(got.epoch, "1970-01-01T00:00:00.000Z");
});
