import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { deviceDeps, shutdownSandbox } from "@ao/library";
import { helpersStopped } from "../../../packages/library/src/helper-process.js";
import { createService } from "./server.js";

const token = "test-drain-0123456789abcdefghijklmnopqrstuvwxyz";

async function configDir() {
  const dir = await mkdtemp(join(tmpdir(), "ao-drain-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

it("keeps admissions open when an embedded service or the citation pool closes", async () => {
  const svc = await createService({ token, worker: null, deps: deviceDeps(await configDir()) });
  await svc.close();
  expect(helpersStopped()).toBe(false);
  await shutdownSandbox();
  expect(helpersStopped()).toBe(false);
});

it("closes citation admission permanently after the standalone service drains its request", async () => {
  const preload = new URL("../tests/citation-drain.mjs", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", "tsx", "--import", preload, "src/main.ts"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^AO_/i.test(k))),
      NODE_ENV: "test", AO_CONFIG_DIR: await configDir(), AO_NO_WORKER: "1", AO_SECRETS: "memory",
    },
  });
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  const closed = once(child, "close");
  child.stdin.on("error", () => {});
  child.stdin.write(token + "\n");
  child.stderr.resume();
  let status: Promise<number> | undefined;
  let result;
  for await (const line of createInterface({ input: child.stdout })) {
    const ready = /^AO_SERVICE_READY port=(\d+)$/.exec(line);
    if (ready) {
      status = fetch(`http://127.0.0.1:${ready[1]}/libraries`, { headers: { authorization: `Bearer ${token}` } })
        .then((res) => res.status, () => 0);
    }
    if (line === "in flight") child.stdin.end();
    if (line.startsWith("drained ")) result = JSON.parse(line.slice("drained ".length));
  }
  expect(await closed).toEqual([0, null]);
  expect(await status).toBe(200);
  const refused = { name: "SandboxError", reason: "resources" };
  expect(result).toEqual({
    closing: true, during: "Invented", pid: expect.any(Number),
    // Shutdown begins before the helper has exited. Its physical place stays occupied.
    stopped: true, liveAtShutdown: 1, active: refused, queued: refused,
    late: refused, afterPoolShutdown: refused, spawned: 1, peakWorkers: 1, live: 0,
  });
  expect(result.pid).not.toBe(child.pid);
});
