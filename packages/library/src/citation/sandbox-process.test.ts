import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { sourceResolver } from "../resources.js";
import { helperUsage } from "./sandbox-input.js";
import { configureSandbox, renderInSandbox, sandboxStats, shutdownSandbox } from "./sandbox.js";

const locale = join(sourceResolver().cslBundleDir(), "locales", "locales-en-US.xml");

it.skipIf(!existsSync(locale) && process.env.CI !== "true")("runs four short distinct styles together when configured", async () => {
  configureSandbox({ maxWorkers: 4 });
  onTestFinished(async () => {
    await shutdownSandbox();
    configureSandbox({});
  });
  const locales = { "en-US": readFileSync(locale, "utf8") };
  const titles = ["A", "B", "C", "D"];
  const work = titles.map((title) => renderInSandbox({
    styleXml: `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
      <info><title>${title}</title><id>synthetic-${title}</id><updated>2026-01-01T00:00:00Z</updated></info>
      <citation><layout><text variable="title"/></layout></citation>
      <bibliography><layout><text variable="title"/></layout></bibliography>
    </style>`,
    lang: "en-US", locales, kind: "bibliography", format: "text", items: [{ id: "1", type: "book", title }],
  }).catch((error) => error.reason));
  expect(await Promise.all(work)).toEqual(titles);
  expect(sandboxStats().live).toBe(4);
  expect(helperUsage()).toBe(0);
});

async function standIn(mode: string, desktop = false) {
  const script = fileURLToPath(new URL("./fixtures/sandbox-service.mjs", import.meta.url));
  const flags = desktop ? ["--max-old-space-size=512"] : [];
  const options = (process.env.NODE_OPTIONS ?? "").replace(/(^|\s)--max[-_]old[-_]space[-_]size(=|\s+)\S+/g, "").trim();
  const service = spawn(process.execPath, [...flags, "--import", "tsx", script, mode], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    env: { ...process.env, NODE_ENV: "test", NODE_OPTIONS: options },
    stdio: ["ignore", "pipe", "pipe"],
  });
  onTestFinished(() => {
    if (service.exitCode === null && service.signalCode === null) service.kill("SIGKILL");
  });
  let stdout = "";
  let stderr = "";
  service.stdout.setEncoding("utf8").on("data", (s: string) => { stdout += s; });
  service.stderr.setEncoding("utf8").on("data", (s: string) => { stderr += s; });
  const outcome = await new Promise((resolve, reject) => {
    service.once("error", reject);
    service.once("close", (code, signal) => resolve({ code, signal }));
  });
  expect(outcome).toEqual({ code: 0, signal: null });
  expect(stderr).not.toMatch(/FATAL ERROR|heap limit|sandbox-memory-worker|Recovered/);
  const result = JSON.parse(stdout);
  expect(result.service).toBe(service.pid);
  expect(result.inheritedHeap).toBe(false);
  expect(result.limits.pid).not.toBe(service.pid);
  return result;
}

it.each(["idle", "shutdown"])("exits without other handles when the helper is %s", async (mode) => {
  const result = await standIn(mode);
  expect(result.stats).toEqual({ spawned: 1, live: mode === "idle" ? 1 : 0, peakWorkers: 1 });
  if (mode === "shutdown") expect(result.exits).toMatchObject([{ pid: result.limits.pid }]);
});

it.skipIf(!existsSync(locale) && process.env.CI !== "true").each([
  ["large", false], ["large", true], ["gradual", false], ["gradual", true],
] as const)("isolates %s allocations and renders again (desktop heap %s)", async (mode, desktop) => {
  const result = await standIn(mode, desktop);
  if (desktop) {
    expect(result.serviceHeapMb).toBeGreaterThanOrEqual(512);
    expect(result.serviceHeapMb).toBeLessThan(1024);
  }
  expect(result.limits).toMatchObject({ maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 });
  expect(result.limits.heapMb).toBeGreaterThanOrEqual(512);
  expect(result.limits.heapMb).toBeLessThan(640);
  expect(result.overridden).toMatchObject({ maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 });
  expect(result.overridden.heapMb).toBeGreaterThanOrEqual(64);
  expect(result.overridden.heapMb).toBeLessThan(128);
  expect(result.failure).toEqual({ name: "SandboxError", reason: "resources" });
  expect(result.ticks).toBeGreaterThan(0);
  expect(result.recovered).toBe("Recovered");
  expect(result.stats).toEqual({ spawned: 3, peakWorkers: 1, live: 0 });
  expect(result.exits).toMatchObject([{ pid: result.limits.pid }, { pid: result.overridden.pid }, { pid: expect.any(Number) }]);
  expect(result.exits[0].code).not.toBe(0);
});
