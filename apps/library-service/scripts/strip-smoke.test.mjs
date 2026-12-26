import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { probeStrip } from "./strip-smoke.mjs";

const posix = process.platform === "linux" || process.platform === "darwin";
const hello = "1 strip 0 hello none 0\n";
const page = "<p>smoke &#38; tea</p><script>discard()</script>";
const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const html = `<html><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta charset="utf-8"></head><body><p>smoke &amp; tea</p></body></html>`;
const body = `1 strip 1 html l1 ${html.length}\n${html}`;
const end = "1 strip 1 end-exit none 0\n";

// An independent, deliberately fragmented wire fixture. No service or capture route.
function fixture(reply, exit = 1, greeting = hello) {
  const app = realpathSync(mkdtempSync(join(tmpdir(), "strip 中 ")));
  onTestFinished(() => rmSync(app, { recursive: true, force: true }));
  if (posix) copyFileSync(new URL("../../../packages/library/build/ao-job-launcher", import.meta.url), join(app, "ao-job-launcher"));
  const workers = join(app, "workers");
  mkdirSync(workers);
  writeFileSync(join(workers, "html-strip-worker.mjs"), "");
  writeFileSync(join(workers, "helper-host.mjs"), `
    import assert from "node:assert/strict";
    const request = ${JSON.stringify("1 strip 1 clean l1 " + page.length + "\n" + page)};
    const response = ${JSON.stringify(reply)};
    const greeting = ${JSON.stringify(greeting)};
    assert.equal(process.cwd(), ${JSON.stringify(workers)});
    assert.deepEqual(process.argv.slice(2), ["strip", ${JSON.stringify(join(workers, "html-strip-worker.mjs"))}, "512"]);
    assert.equal(process.env.AO_HELPER_PARENT, ${JSON.stringify(String(process.pid))});
    assert.equal(process.ppid, ${process.pid});
    let input = "";
    let ready = false;
    process.stdin.on("data", chunk => {
      if (!ready) process.exit(3);
      input += chunk;
      if (input.length < request.length) return;
      assert.equal(input, request);
      process.stdout.write(response.slice(0, 30));
      setTimeout(() => process.stdout.write(response.slice(30), () => process.exit(${exit})), 15);
    });
    process.stdout.write(greeting.slice(0, 4));
    setTimeout(() => {
      ready = true;
      process.stdout.write(greeting.slice(4));
    }, 15);
  `);
  return app;
}

it("waits for the hello, full answer, terminal frame and real exit", async () => {
  const pid = await probeStrip(fixture(body + end));
  expect(pid).toBeGreaterThan(1);
  if (posix) expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
});

it.each([
  ["wrong hello", body + end, 1, hello.replace("strip", "other")],
  ["unsolicited answer", body + end, 1, hello + body],
  ["wrong content", body.replace("smoke", "other") + end],
  ["missing end", body],
  ["wrong end", body + end.replace("exit", "host")],
  ["trailing data", body + end + "private diagnostic"],
  ["wrong exit", body + end, 0],
])("rejects %s without echoing output", async (_, ...args) => {
  await expect(probeStrip(fixture(...args))).rejects.toThrow(/^strip helper probe failed$/);
});

it.skipIf(!posix)("rejects a launcher reporting failure on fd 3 despite a good transcript", async () => {
  const app = fixture(body + end);
  writeFileSync(join(app, "ao-job-launcher"), '#!/bin/sh\nprintf x >&3\nexec 3>&-\nshift 2\nexec "$@"\n');
  await expect(probeStrip(app)).rejects.toThrow(/^strip helper probe failed$/);
});
