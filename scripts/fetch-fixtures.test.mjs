// The pinned test files: a copy outside the worktree makes a fresh one need no network; no file with other bytes is ever taken.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURES, fetchOne } from "./fetch-fixtures.mjs";

const BYTES = Buffer.from("invented test file");
const f = { name: "invented.bin", url: "https://example.org/invented.bin", sha256: createHash("sha256").update(BYTES).digest("hex") };
const offline = async () => {
  throw new TypeError("fetch failed");
};
const answers = (body) => async () => new Response(body);

function places(t) {
  const tmp = mkdtempSync(join(tmpdir(), "ao-fixtures-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  return { out: join(tmp, "worktree"), cache: join(tmp, "cache") };
}

test("a fetched file is kept twice; a fresh worktree takes the second copy without a network", async (t) => {
  const { out, cache } = places(t);
  assert.equal(await fetchOne(f, { out, cache, get: answers(BYTES) }), `ok ${f.name} (${BYTES.length} bytes)`);
  assert.deepEqual([readdirSync(out), readdirSync(cache)], [[f.name], [f.name]]);
  const fresh = `${out}-2`;
  assert.equal(await fetchOne(f, { out: fresh, cache, get: offline }), `ok (cached) ${f.name}`);
  assert.deepEqual(readFileSync(join(fresh, f.name)), BYTES);
});

test("a worktree that has the file already gives the second copy", async (t) => {
  const { out, cache } = places(t);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, f.name), BYTES);
  assert.equal(await fetchOne(f, { out, cache, get: offline }), `ok (cached) ${f.name}`);
  assert.deepEqual(readFileSync(join(cache, f.name)), BYTES);
});

test("other bytes are never taken, neither from the second copy nor from the network", async (t) => {
  const { out, cache } = places(t);
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, f.name), "cut off");
  assert.match(await fetchOne(f, { out, cache, get: offline }), /^SKIP invented\.bin: download failed/);
  assert.match(await fetchOne(f, { out, cache, get: answers("something else") }), /^SKIP invented\.bin: sha256 mismatch/);
  assert.equal(existsSync(join(out, f.name)), false);
  assert.match(await fetchOne(f, { out, cache, get: answers(BYTES) }), /^ok invented\.bin/);
  assert.deepEqual(readFileSync(join(cache, f.name)), BYTES);
});

// What a folder kept between runs on GitHub leans on (FR-1311): the worktree's own folder is checked like the second copy.
test("other bytes in the worktree's own folder are never taken; the right file there needs no request", async (t) => {
  const { out, cache } = places(t);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, f.name), "a spoiled restore");
  assert.match(await fetchOne(f, { out, cache, get: offline }), /^SKIP invented\.bin: download failed/);
  assert.equal(existsSync(join(cache, f.name)), false);
  assert.equal(await fetchOne(f, { out, cache, get: answers(BYTES) }), `ok ${f.name} (${BYTES.length} bytes)`);
  assert.deepEqual(readFileSync(join(out, f.name)), BYTES);
  assert.deepEqual(readdirSync(out), [f.name]);
  let calls = 0;
  const counted = async () => {
    calls++;
    throw new TypeError("fetch failed");
  };
  // No second copy either: the file in the folder alone must do.
  assert.equal(await fetchOne(f, { out, cache: join(cache, "absent"), get: counted }), `ok (cached) ${f.name}`);
  assert.equal(calls, 0);
});

test("no room for the second copy is no failure", async (t) => {
  const { out, cache } = places(t);
  writeFileSync(cache, "a file where the folder should be");
  assert.match(await fetchOne(f, { out, cache, get: answers(BYTES) }), /^ok invented\.bin/);
  assert.deepEqual(readFileSync(join(out, f.name)), BYTES);
});

test("every pinned file has a name of its own, a checksum and a line in the attributions", () => {
  const text = readFileSync(new URL("../tests/fixtures/ATTRIBUTION.md", import.meta.url), "utf8");
  assert.equal(new Set(FIXTURES.map((x) => x.name)).size, FIXTURES.length);
  for (const x of FIXTURES) {
    assert.match(x.sha256, /^[0-9a-f]{64}$/);
    assert.ok(text.includes(`| \`${x.name}\` |`) && text.includes(`- \`${x.name}\`: \`${x.sha256}\``), x.name);
  }
});
