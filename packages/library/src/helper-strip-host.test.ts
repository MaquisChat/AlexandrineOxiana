import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { PRESCAN_LIMITS, SNAPSHOT_CSP, stripHtml } from "./capture/html-strip.mjs";

const host = fileURLToPath(new URL("./helper-host.mjs", import.meta.url));
const cleaner = fileURLToPath(new URL("./capture/html-strip-worker.mjs", import.meta.url));
// As for citeproc, pnpm installs aliases. Include both the lookup and real package roots.
const parse5 = join(dirname(host), "../node_modules/parse5");
const entities = join(dirname(realpathSync(parse5)), "entities");
const hello = "1 strip 0 hello none 0\n";
const end = "1 strip 1 end-exit none 0\n";
const plain = "1 strip 1 clean l1 1\nx";

function fixture(code: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ao strip ")));
  const file = join(dir, "worker.mjs");
  writeFileSync(file, 'import { parentPort, workerData, resourceLimits } from "node:worker_threads";\n' + code);
  onTestFinished(() => { unlinkSync(file); rmdirSync(dir); });
  return file;
}

// Use literal frames independently of the service codec and wait for the real host's exit.
async function run(input: string | Buffer, worker = cleaner, { parent = process.pid, extra = [] as string[], heap = 512, afterReply = false } = {}) {
  const reads = [dirname(host), dirname(worker), parse5, realpathSync(parse5), entities, realpathSync(entities)];
  const child = spawn(process.execPath, [
    "--permission", ...reads.map((p) => "--allow-fs-read=" + p), "--allow-worker",
    "--disable-warning=SecurityWarning", "--disallow-code-generation-from-strings",
    host, "strip", worker, String(heap), ...extra,
  ], {
    cwd: dirname(host), windowsHide: true,
    env: { AO_HELPER_PARENT: String(parent), NODE_V8_COVERAGE: undefined, SYSTEMROOT: process.env.SYSTEMROOT },
  });
  const closed = once(child, "close");
  onTestFinished(async () => {
    child.kill("SIGKILL");
    await closed;
  });
  const chunks: Buffer[] = [];
  let diagnostics = 0;
  let total = 0;
  child.stderr.on("data", (b: Buffer) => { diagnostics += b.length; });
  child.stdin.on("error", () => {});
  child.stdout.on("data", (b: Buffer) => {
    chunks.push(b);
    total += b.length;
    if (total === hello.length) child.stdin.write(input);
    if (afterReply && total === hello.length + "1 strip 1 html l1 1\na".length) child.stdin.write("1");
  });
  await closed;
  expect(diagnostics).toBe(0);
  return Buffer.concat(chunks).toString("latin1");
}

describe("one-shot strip helper host", () => {
  it("requires the expected parent and no citation anchor", async () => {
    expect(await run(plain, cleaner, { parent: process.pid + 1 })).toBe("");
    expect(await run(plain, cleaner, { extra: [host] })).toBe("");
  });

  it("runs the cleaner on a large direct import and returns the exact wide snapshot with CSP", async () => {
    const page = "<p" + " ".repeat(5 * 1024 * 1024) + ">中</p>";
    const data = Buffer.from(page, "utf16le");
    const input = Buffer.concat([Buffer.from("1 strip 1 clean u16 " + data.length + "\n"), data]);
    const html = stripHtml("<p>中</p>");
    expect(html).toContain(SNAPSHOT_CSP);
    const bytes = Buffer.from(html, "utf16le");
    expect(await run(input)).toBe(hello + "1 strip 1 html u16 " + bytes.length + "\n" + bytes.toString("latin1") + end);
  });

  it("receives the real worker's depth refusal", async () => {
    const page = "<div>".repeat(PRESCAN_LIMITS.depth + 1);
    expect(await run("1 strip 1 clean l1 " + page.length + "\n" + page)).toBe(hello + "1 strip 1 depth none 0\n" + end);
  });

  it.each([
    ["too deeply nested", "depth"], ["too many elements", "elements"], ["too many attributes", "attributes"],
    ["too many attribute bytes", "attribute-bytes"], ["its markup does not settle", "unsettled"],
  ])("maps only the known refusal %s", async (reason, op) => {
    const worker = fixture(`parentPort.postMessage({ ok: false, refused: true, reason: ${JSON.stringify(reason)} });`);
    expect(await run(plain, worker)).toBe(hello + "1 strip 1 " + op + " none 0\n" + end);
  });

  it("returns only a plain failure on ordinary worker failure and discards worker output", async () => {
    const worker = fixture(`
      console.log("private"); console.error("private");
      parentPort.postMessage({ ok: false, refused: false, reason: undefined });
    `);
    expect(await run(plain, worker)).toBe(hello + "1 strip 1 failed none 0\n" + end);
  });

  it.each([
    '{ ok: false, refused: true, reason: "private" }', '{ ok: false, refused: false, reason: "private" }',
    '{ ok: false, refused: false, extra: undefined }', '{ ok: true, html: 1 }',
    '{ ok: true, html: "private", extra: 1 }', '{ ok: "true", html: "private" }',
    '{ ok: true, html: "中".repeat(24 * 1024 * 1024 + 1) }',
  ])("rejects malformed or oversized worker output (%#)", async (value) => {
    const reply = await run(plain, fixture(`parentPort.postMessage(${value});`));
    expect(reply.length).toBeLessThan(128);
    expect(reply).toBe(hello + "1 strip 1 end-host none 0\n");
  });

  it("uses the requested heap and drains an answer before a later error", async () => {
    const worker = fixture(`
      if (workerData.html !== "x" || resourceLimits.maxOldGenerationSizeMb !== 512) throw new Error();
      parentPort.postMessage({ ok: true, html: "z".repeat(512000) });
      throw new Error("private");
    `);
    expect(await run(plain, worker)).toBe(hello + "1 strip 1 html l1 512000\n" + "z".repeat(512000) + "1 strip 1 end-error none 0\n");
  });

  it("rejects the first byte of a new header even after the first answer is complete", async () => {
    const worker = fixture(`
      if (resourceLimits.maxOldGenerationSizeMb !== 256) throw new Error();
      parentPort.postMessage({ ok: true, html: "a" });
      setInterval(() => {}, 1000);
    `);
    expect(await run(plain, worker, { heap: 256, afterReply: true })).toBe(hello + "1 strip 1 html l1 1\na1 strip 1 end-host none 0\n");
  });

  it("does not deliver a duplicate answer", async () => {
    const worker = fixture('for (const html of ["a", "private"]) parentPort.postMessage({ ok: true, html });');
    expect(await run(plain, worker)).toBe(hello + "1 strip 1 html l1 1\na1 strip 1 end-host none 0\n");
  });

  it.each(["1 strip 1 html l1 5\n", "1 strip 1 failed none 0\n", "1 cite 1 style l1 5\n"])(
    "rejects the wrong direction or kind before accepting any body (%#)", async (input) => {
      expect(await run(input)).toBe(hello + "1 strip 0 end-host none 0\n");
    },
  );

  it("rejects even a partial second request while the first worker is running", async () => {
    const worker = fixture("setInterval(() => {}, 1000);");
    expect(await run(plain + "1", worker)).toBe(hello + "1 strip 1 end-host none 0\n");
  });
});
