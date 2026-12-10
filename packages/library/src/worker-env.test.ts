import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jobProcessEnv, withTelemetryOff } from "./job-process.js";
import { startWorker, workerEnv } from "./worker-client.js";

// FR-872's switch and FR-875/FR-876's three: onnxruntime sends no usage reports, the speech library's hub stays offline
// and sends no usage requests, the video downloader's helper program checks for no update.
const SWITCHES = ["ORT_DISABLE_TELEMETRY", "HF_HUB_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "DENO_NO_UPDATE_CHECK"];
const switchesIn = (env: Record<string, string>) => Object.entries(env).filter(([k]) => SWITCHES.includes(k.toUpperCase())).sort();
const allOn = SWITCHES.map((k) => [k, "1"]).sort();
const allOff = (): Record<string, string> =>
  Object.fromEntries(SWITCHES.flatMap((k) => [[k, "0"], [k.toLowerCase(), "0"], [k[0] + k.slice(1).toLowerCase(), "false"]]));

describe("withTelemetryOff", () => {
  it("FR-875/FR-876: returns the four switches at 1 in one spelling each, keeps every other name, and leaves its input as it was", () => {
    const given = { ORT_DISABLE_TELEMETRY: "0", hf_hub_offline: "0", Hf_Hub_Disable_Telemetry: "false", DENO_NO_UPDATE_CHECK: "0", OTHER: "x" };
    const copy = { ...given };
    expect(withTelemetryOff(given)).toEqual({
      OTHER: "x",
      ORT_DISABLE_TELEMETRY: "1",
      HF_HUB_OFFLINE: "1",
      HF_HUB_DISABLE_TELEMETRY: "1",
      DENO_NO_UPDATE_CHECK: "1",
    });
    expect(given).toEqual(copy);
  });
});

describe("workerEnv", () => {
  it("neither worker mode inherits a desktop selection from its ambient environment", () => {
    const ambient = { AO_EXTERNAL_DOWNLOAD_LOCATION: "parent", ao_external_download_location: "alias" };
    for (const env of [workerEnv(ambient), jobProcessEnv(ambient, "/job/tmp")]) {
      expect(Object.keys(env).filter((k) => k.toUpperCase() === "AO_EXTERNAL_DOWNLOAD_LOCATION")).toEqual([]);
    }
  });

  it("never passes the passphrase or the worker token, but keeps other AO_ settings", () => {
    const env = workerEnv({ PATH: "/bin", AO_PASSPHRASE: "secret", ao_passphrase: "secret2", AO_WORKER_TOKEN: "t", AO_TOOLS_DIR: "/t" });
    expect(Object.keys(env).map((k) => k.toUpperCase()).sort()).toEqual(["AO_TOOLS_DIR", ...SWITCHES, "PATH"].sort());
    expect(JSON.stringify(env)).not.toContain("secret");
  });

  it("never passes the library service's own token variable, whatever its case (R98, defence in depth)", () => {
    const env = workerEnv({ PATH: "/bin", AO_SERVICE_TOKEN: "service-secret", ao_service_token: "service-secret2", AO_TOOLS_DIR: "/t" });
    expect(Object.keys(env).map((k) => k.toUpperCase()).sort()).toEqual(["AO_TOOLS_DIR", ...SWITCHES, "PATH"].sort());
    expect(JSON.stringify(env)).not.toContain("service-secret");
  });

  it("always switches off the voice filter library's usage reporting, whatever the app's environment says (FR-872)", () => {
    expect(workerEnv({ PATH: "/bin" }).ORT_DISABLE_TELEMETRY).toBe("1");
    const env = workerEnv({ PATH: "/bin", ORT_DISABLE_TELEMETRY: "0", ort_disable_telemetry: "0", Ort_Disable_Telemetry: "false" });
    expect(Object.entries(env).filter(([k]) => k.toUpperCase() === "ORT_DISABLE_TELEMETRY")).toEqual([["ORT_DISABLE_TELEMETRY", "1"]]);
  });

  it("FR-875/FR-876: always forces all four switches to 1, in one spelling each, whatever the app's environment says", () => {
    expect(switchesIn(workerEnv({ PATH: "/bin" }))).toEqual(allOn);
    expect(switchesIn(workerEnv({ PATH: "/bin", ...allOff() }))).toEqual(allOn);
  });

  it("FR-875/FR-876: a started worker gets all four switches set to 1 even when the app's environment and opts.env say otherwise", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ao-worker-env-"));
    const dump = join(dir, "env.json");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env)); console.log("AO_WORKER_READY port=1"); setInterval(() => {}, 1000);`;
    const before = Object.fromEntries(SWITCHES.map((k) => [k, process.env[k]]));
    for (const k of SWITCHES) process.env[k] = "0";
    try {
      const handle = await startWorker({ command: [process.execPath, "-e", script], env: allOff(), readyTimeoutMs: 30_000 });
      await handle.stop();
      const seen = JSON.parse(await readFile(dump, "utf8")) as Record<string, string>;
      expect(switchesIn(seen)).toEqual(allOn);
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("a started worker gets ORT_DISABLE_TELEMETRY=1 even when the app's environment and opts.env say otherwise (FR-872)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ao-worker-env-"));
    const dump = join(dir, "env.json");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env)); console.log("AO_WORKER_READY port=1"); setInterval(() => {}, 1000);`;
    const before = process.env.ORT_DISABLE_TELEMETRY;
    process.env.ORT_DISABLE_TELEMETRY = "0";
    try {
      const handle = await startWorker({
        command: [process.execPath, "-e", script],
        env: { ORT_DISABLE_TELEMETRY: "0", ort_disable_telemetry: "0" },
        readyTimeoutMs: 30_000,
      });
      await handle.stop();
      const seen = JSON.parse(await readFile(dump, "utf8")) as Record<string, string>;
      expect(Object.entries(seen).filter(([k]) => k.toUpperCase() === "ORT_DISABLE_TELEMETRY")).toEqual([["ORT_DISABLE_TELEMETRY", "1"]]);
    } finally {
      if (before === undefined) delete process.env.ORT_DISABLE_TELEMETRY;
      else process.env.ORT_DISABLE_TELEMETRY = before;
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("a worker started while the service's token variable is set does not see it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ao-worker-env-"));
    const dump = join(dir, "env.json");
    // A stand-in worker: it records its environment, says it is ready, and waits to be stopped.
    const script = `require("node:fs").writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env)); console.log("AO_WORKER_READY port=1"); setInterval(() => {}, 1000);`;
    const before = process.env.AO_SERVICE_TOKEN;
    process.env.AO_SERVICE_TOKEN = "service-token-that-must-not-reach-a-child-0123456789";
    try {
      const handle = await startWorker({ command: [process.execPath, "-e", script], readyTimeoutMs: 30_000 });
      await handle.stop();
      const seen = await readFile(dump, "utf8");
      expect(Object.keys(JSON.parse(seen) as Record<string, string>).filter((k) => /SERVICE_TOKEN/i.test(k))).toEqual([]);
      expect(seen).not.toContain("service-token-that-must-not-reach-a-child");
    } finally {
      if (before === undefined) delete process.env.AO_SERVICE_TOKEN;
      else process.env.AO_SERVICE_TOKEN = before;
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
