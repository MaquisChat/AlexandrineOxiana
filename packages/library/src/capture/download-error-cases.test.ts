/**
 * The shared cases of "this error text of the downloader means this failure code" (FR-773): the
 * worker owns them (services/media-worker/tests/fixtures/download-error-cases.json, read there by
 * tests/test_download_error_cases.py against the worker's own `map_error`); here the same cases run
 * through the stand-in worker's `mapError`, so that the two tables cannot drift apart unseen.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ERROR_PATTERNS, mapError } from "./testing.js";

const CASES_FILE = fileURLToPath(new URL("../../../../services/media-worker/tests/fixtures/download-error-cases.json", import.meta.url));
const CASES = JSON.parse(readFileSync(CASES_FILE, "utf8")) as Array<{ stderr: string; code: string; why: string; signedIn?: true }>;

describe("the stand-in worker names the shared download error cases as the worker does (FR-773)", () => {
  it("every case is well formed", () => {
    expect(CASES.length).toBeGreaterThan(0);
    for (const { signedIn, ...c } of CASES) {
      expect(signedIn ?? true).toBe(true); // the job used the browser's sign-in
      expect(Object.keys(c).sort()).toEqual(["code", "stderr", "why"]);
      for (const v of Object.values(c)) expect(typeof v === "string" && v.length > 0).toBe(true);
    }
  });

  // One test per case, so that a drift reports every case it touches.
  it.each(CASES)("$why", (c) => {
    expect(mapError(c.stderr, c.signedIn)).toBe(c.code);
  });

  // The cases cannot show a pattern that only one of the two tables has (FR-1029): the tables themselves must be the same.
  it("the stand-in's table is the worker's, pattern for pattern, in the same order", () => {
    const worker = readFileSync(fileURLToPath(new URL("../../../../services/media-worker/ao_worker/download.py", import.meta.url)), "utf8");
    const table = /^_ERROR_PATTERNS = \[\n([\s\S]*?)^\]\n/m.exec(worker)![1]!.replace(/^\s*#.*$/gm, "");
    // Each entry is ("CODE", re.compile(r"..." r"...", re.I)); the pieces of a long pattern stand one below the other.
    const rows = [...table.matchAll(/\("([A-Z_]+)", re\.compile\(([\s\S]*?), re\.I\)\)/g)].map((m) => [m[1], [...m[2]!.matchAll(/r"([^"]*)"/g)].map((x) => x[1]).join("")]);
    expect(rows.length).toBeGreaterThan(5);
    expect(ERROR_PATTERNS.map(([code, re]) => [code, re.source])).toEqual(rows);
    for (const [, re] of ERROR_PATTERNS) expect(re.flags).toBe("i");
  });

  it("every code the stand-in's table can name has a case", () => {
    const tableCodes = new Set([...ERROR_PATTERNS.map(([code]) => code), "EXTRACTOR_ERROR"]);
    const caseCodes = new Set(CASES.map((c) => c.code));
    expect([...tableCodes].filter((code) => !caseCodes.has(code))).toEqual([]);
  });
});
