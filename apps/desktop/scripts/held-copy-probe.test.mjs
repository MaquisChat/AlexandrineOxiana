// FR-887: the held-copy probe (held-copy-probe.mjs), which the Mac build runs to learn whether a file
// whose name was removed reads link count 0 and can be overwritten through an open descriptor.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatLine } from "./held-copy-probe.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "held-copy-probe.mjs");
const FORM = /^held-copy: link count 0 after the name went: (yes|NO|failed \(\w+\)); zeros read back: (yes|NO|failed \(\w+\)); zeroing \d+ MB took (\d+ ms|failed \(\w+\)), largest pause (\d+ ms|failed \(\w+\)); a lock's own part: (\d+ ms|failed \(\w+\)) \(\d+ MB and 20 files\), (\d+ ms|failed \(\w+\)) \(500 files\); open files for a Node process started at 256: (\d+|unlimited|not measured|failed \(\w+\))$/;

const GOOD = {
  sizeMb: 2048,
  linkCountZero: true,
  zerosReadBack: true,
  zeroingMs: 1234,
  largestPauseMs: 7,
  lockLargeMs: 12,
  lockManyMs: 9,
  openFiles: "10240",
};

describe("formatLine", () => {
  it("writes the line in the agreed form", () => {
    assert.equal(
      formatLine(GOOD),
      "held-copy: link count 0 after the name went: yes; zeros read back: yes; zeroing 2048 MB took 1234 ms, largest pause 7 ms; a lock's own part: 12 ms (2048 MB and 20 files), 9 ms (500 files); open files for a Node process started at 256: 10240",
    );
  });
  it("writes NO for a failed answer, failed (code) for a thrown measurement, and the word unlimited", () => {
    const line = formatLine({
      ...GOOD,
      linkCountZero: false,
      zerosReadBack: { error: "EACCES" },
      lockManyMs: { error: "EACCES" },
      openFiles: "unlimited",
    });
    assert.match(line, /link count 0 after the name went: NO;/);
    assert.match(line, /zeros read back: failed \(EACCES\);/);
    assert.match(line, /\(500 files\); open files for a Node process started at 256: unlimited$/);
    assert.match(line, /failed \(EACCES\) \(500 files\)/);
    assert.match(line, FORM);
  });
  it("never holds a quotation mark, whatever the result", () => {
    for (const r of [GOOD, { ...GOOD, linkCountZero: false, zerosReadBack: { error: 'E"X' }, openFiles: "not measured" }]) {
      assert.doesNotMatch(formatLine(r), /"/);
    }
  });
});

describe("the program", () => {
  it("prints the line, writes the same line to the JSON file, exits 0, and leaves its folder gone", () => {
    const dir = mkdtempSync(join(tmpdir(), "ao-hcp-test-"));
    const outDir = mkdtempSync(join(tmpdir(), "ao-hcp-out-"));
    const out = join(outDir, "result.json");
    try {
      const r = spawnSync(process.execPath, [SCRIPT, "--size-mb", "4", "--dir", dir, "--out", out], { encoding: "utf8", timeout: 120000 });
      assert.equal(r.status, 0, r.stderr);
      const lines = r.stdout.split("\n").filter((l) => l.startsWith("held-copy:"));
      assert.equal(lines.length, 1, r.stdout);
      const line = lines[0];
      assert.match(line, FORM);
      assert.doesNotMatch(line, /"/);
      if (process.platform === "linux") {
        assert.match(line, /link count 0 after the name went: yes; zeros read back: yes;/);
      }
      assert.equal(JSON.parse(readFileSync(out, "utf8")).line, line);
      assert.deepEqual(readdirSync(dir), [], "the script's own folder is gone");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
