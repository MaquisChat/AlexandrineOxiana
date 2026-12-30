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

// The steps of ci.yml and desktop-macos.yml that keep the folder between runs (FR-1311), read as text: nothing else
// in the repository would notice a later edit that lets a partly filled folder be saved or a missing file pass.
function workflowSteps(text) {
  const steps = [];
  let cur;
  for (const line of text.split("\n")) {
    if (/^ {6}- /.test(line)) steps.push((cur = [line.slice(8)]));
    else if (cur && /^ {8}\S/.test(line)) cur.push(line.slice(8));
    else if (cur && /^ {9,}\S/.test(line)) cur[cur.length - 1] += `\n${line.slice(8)}`;
    else cur = undefined;
  }
  return steps.map((lines) => Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).replace(/^ /, "")])));
}

// One folder under one key in all three places, so each job finds what another saved.
const FOLDER = "path: tests/fixtures/downloaded";
const RESTORE_WITH = `\n  ${FOLDER}\n  key: test-fixtures-\${{ hashFiles('scripts/fetch-fixtures.mjs') }}\n  restore-keys: |\n    test-fixtures-`;
const SAVE_WITH = `\n  ${FOLDER}\n  key: \${{ steps.fixtures-cache.outputs.cache-primary-key }}`;
const MAC_CACHE = "@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0";
const KEPT = [
  // "more" is what every step of that workflow carries besides; it follows "uses" in the cache steps.
  { file: "ci.yml", jobs: 2, fetchKeys: ["name", "run"], run: /^(pnpm fetch-fixtures|node scripts\/fetch-fixtures\.mjs)$/, action: "@v4", more: {} },
  {
    file: "desktop-macos.yml",
    jobs: 1,
    fetchKeys: ["name", "timeout-minutes", "run"],
    run: /^node scripts\/fetch-fixtures\.mjs$/,
    action: MAC_CACHE,
    more: { "timeout-minutes": "5" },
  },
];

for (const w of KEPT) {
  test(`${w.file}: wherever the files are fetched the folder is restored, then fetched and checked, then saved only after a fetch that succeeded (FR-1311)`, () => {
    const steps = workflowSteps(readFileSync(new URL(`../.github/workflows/${w.file}`, import.meta.url), "utf8"));
    const at = steps.flatMap((s, i) => (s.name === "Pinned test fixtures" ? [i] : []));
    assert.equal(at.length, w.jobs);
    for (const i of at) {
      const [restore, fetch, save] = steps.slice(i - 1, i + 2);
      // The fetch step alone decides: no "continue-on-error", no "if".
      assert.deepEqual(Object.keys(fetch), w.fetchKeys);
      assert.match(fetch.run, w.run);
      assert.deepEqual(restore, {
        name: "Restore the pinned test fixtures",
        id: "fixtures-cache",
        uses: `actions/cache/restore${w.action}`,
        ...w.more,
        with: RESTORE_WITH,
      });
      // An "if" without a status function runs only when every step before it succeeded.
      assert.deepEqual(save, {
        name: "Save the pinned test fixtures (straight after fetching them)",
        if: "steps.fixtures-cache.outputs.cache-hit != 'true'",
        uses: `actions/cache/save${w.action}`,
        ...w.more,
        with: SAVE_WITH,
      });
    }
  });
}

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
