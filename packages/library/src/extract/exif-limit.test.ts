/**
 * FR-785 (R736 5): exiftool's limit for one file is 120 seconds, one named constant given to the process pool.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("exiftool-vendored", () => ({
  ExifTool: class {
    constructor(options: unknown) {
      made.options.push(options);
    }
    read(): Promise<unknown> {
      return Promise.resolve({});
    }
    end(): Promise<void> {
      return Promise.resolve();
    }
  },
}));

const { EXIFTOOL_TASK_TIMEOUT_MS, extractExif, shutdownExif } = await import("./exif.js");

afterAll(async () => {
  await shutdownExif();
});

describe("exiftool's limit for one file (FR-785)", () => {
  it("is 120 seconds, given to the process pool", async () => {
    expect(EXIFTOOL_TASK_TIMEOUT_MS).toBe(120_000);
    await extractExif("/nowhere/photo.jpg");
    expect(made.options).toEqual([expect.objectContaining({ taskTimeoutMillis: 120_000 })]);
  });
});
