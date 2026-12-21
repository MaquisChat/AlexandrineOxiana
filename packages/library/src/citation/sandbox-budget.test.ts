import { afterEach, expect, it, vi } from "vitest";

const MiB = 1024 * 1024;

afterEach(() => {
  vi.doUnmock("node:v8");
  vi.resetModules();
});

it("accounts for simultaneous callers to the last byte, then permits new work", async () => {
  const { HelperBudget, helperUsage, reserveHelperBytes } = await import("./sandbox-input.js");
  expect(helperUsage()).toBe(0);
  const release = reserveHelperBytes(64 * MiB);
  const caller = new HelperBudget();
  caller.grow(160 * MiB);
  caller.grow(160 * MiB);
  expect(helperUsage()).toBe(384 * MiB);
  expect(() => caller.grow(1)).toThrow();
  expect(() => reserveHelperBytes(1)).toThrow();
  caller.shrink(1);
  const last = reserveHelperBytes(1);
  release();
  release();
  expect(helperUsage()).toBe(320 * MiB);
  caller.release();
  caller.release();
  expect(helperUsage()).toBe(1);
  last();
  expect(helperUsage()).toBe(0);
});

it("cannot reduce another caller's charge or reopen a released budget", async () => {
  const { HelperBudget, helperUsage, reserveHelperBytes } = await import("./sandbox-input.js");
  const other = reserveHelperBytes(10);
  const caller = new HelperBudget();
  caller.grow(10);
  for (const bad of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => caller.grow(bad)).toThrow();
    expect(() => caller.shrink(bad)).toThrow();
  }
  expect(() => caller.shrink(11)).toThrow();
  expect(helperUsage()).toBe(20);
  caller.release();
  expect(() => caller.grow(10)).toThrow();
  expect(() => caller.shrink(10)).toThrow();
  expect(helperUsage()).toBe(10);
  other();
});

it("checks actual V8 headroom independently on every growth", async () => {
  let available = 128 * MiB + 1;
  vi.doMock("node:v8", () => ({ getHeapStatistics: () => ({ total_available_size: available }) }));
  const { HelperBudget, helperUsage } = await import("./sandbox-input.js");
  const caller = new HelperBudget();
  caller.grow(1);
  available--;
  expect(() => caller.grow(1)).toThrow();
  expect(helperUsage()).toBe(1);
  caller.release();
});
