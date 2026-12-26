// Independent check of the shipped host, launcher and bundled cleaner. The caller
// instruments disposable copies of both entry points to check their permissions.
import { spawn } from "node:child_process";
import { join } from "node:path";

const hello = "1 strip 0 hello none 0\n";
const page = "<p>smoke &#38; tea</p><script>discard()</script>";
const request = `1 strip 1 clean l1 ${page.length}\n${page}`;
const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const html = `<html><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta charset="utf-8"></head><body><p>smoke &amp; tea</p></body></html>`;
const expected = Buffer.from(`${hello}1 strip 1 html l1 ${html.length}\n${html}1 strip 1 end-exit none 0\n`);

export async function probeStrip(app) {
  const workers = join(app, "workers");
  const parent = String(process.pid);
  const posix = process.platform === "darwin" || process.platform === "linux";
  const stdio = ["pipe", "pipe", "pipe"];
  if (posix) {
    // Launcher status, then the two inherited descriptors the launcher must close.
    stdio.push("pipe", ...Array(142).fill("ignore"));
    stdio[142] = stdio[145] = 1;
  }
  const error = new Error("strip helper probe failed");
  let child;
  try {
    child = spawn(posix ? join(app, "ao-job-launcher") : process.execPath, [
      ...(posix ? ["--helper", parent, process.execPath] : []),
      "--permission", "--allow-fs-read=" + app, "--allow-worker",
      "--disable-warning=SecurityWarning", "--disallow-code-generation-from-strings",
      join(workers, "helper-host.mjs"), "strip", join(workers, "html-strip-worker.mjs"), "512",
    ], {
      cwd: workers, stdio, windowsHide: true, shell: false, detached: false,
      env: { LANG: "C.UTF-8", TZ: "UTC", AO_HELPER_PARENT: parent, NODE_V8_COVERAGE: undefined },
    });
  } catch {
    throw error;
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(fail, 10_000);
    let failed = false;
    let launched = !posix;
    let sent = false;
    let offset = 0;

    function fail() {
      if (failed) return;
      failed = true;
      if (child.pid) child.kill("SIGKILL");
      for (const pipe of child.stdio ?? []) pipe?.destroy();
    }
    function send() {
      if (!failed && launched && !sent && offset === hello.length) {
        sent = true;
        // Keep stdin open. EOF tells the real host that its parent has gone.
        child.stdin.write(request);
      }
    }
    child.on("error", fail);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      // helper-host exits with 1 even after its normal end-exit frame.
      if (!failed && sent && offset === expected.length && code === 1 && !signal) resolve(child.pid);
      else reject(error);
    });
    for (const pipe of child.stdio ?? []) pipe?.on("error", fail);
    if (!child.pid || !child.stdin || !child.stdout || !child.stderr || (posix && !child.stdio[3])) return fail();
    if (posix) {
      child.stdio[3].on("data", fail);
      child.stdio[3].once("end", () => {
        launched = true;
        send();
      });
    }
    child.stderr.on("data", fail);
    child.stdout.on("data", chunk => {
      // Never accumulate untrusted output, even for a broken artifact.
      const next = offset + chunk.length;
      if ((!sent && next > hello.length) || !chunk.equals(expected.subarray(offset, next))) return fail();
      offset = next;
      send();
    });
  });
}
