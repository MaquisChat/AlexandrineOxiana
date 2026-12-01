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
const CASES = JSON.parse(readFileSync(CASES_FILE, "utf8")) as Array<{ stderr: string; code: string; why: string }>;

describe("the stand-in worker names the shared download error cases as the worker does (FR-773)", () => {
  it("every case is well formed", () => {
    expect(CASES.length).toBeGreaterThan(0);
    for (const c of CASES) {
      expect(Object.keys(c).sort()).toEqual(["code", "stderr", "why"]);
      for (const v of Object.values(c)) expect(typeof v === "string" && v.length > 0).toBe(true);
    }
  });

  it("each case gets the worker's code", () => {
    for (const c of CASES) expect({ why: c.why, code: mapError(c.stderr) }).toEqual({ why: c.why, code: c.code });
  });

  it("every code the stand-in's table can name has a case", () => {
    const tableCodes = new Set([...ERROR_PATTERNS.map(([code]) => code), "EXTRACTOR_ERROR"]);
    const caseCodes = new Set(CASES.map((c) => c.code));
    expect([...tableCodes].filter((code) => !caseCodes.has(code))).toEqual([]);
  });
});
