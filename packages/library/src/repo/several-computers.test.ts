/** "Several computers use this library" (design of FR-1065, 2.1): said from the logs alone. */
import type { AuditEvent } from "@ao/core";
import { describe, expect, it } from "vitest";
import { noteDevices, severalComputers, type RepoCore } from "./state.js";

const NOW = "2026-11-10T09:30:00.000Z";
/** Entries as "device day". */
function several(...entries: string[]): boolean {
  const core = { device: "A", devices: new Map(), clock: () => new Date(NOW) } as unknown as RepoCore;
  noteDevices(core, entries.map((e) => ({ device: e.split(" ")[0], at: `${e.split(" ")[1]}T10:00:00.000Z` }) as AuditEvent));
  return severalComputers(core);
}

describe("severalComputers", () => {
  it("one computer, or a library with no entry yet: no", () => {
    expect(several()).toBe(false);
    expect(several("A 2026-01-01", "A 2026-11-09")).toBe(false);
  });
  it("another computer has an entry later than this one's first: yes, however long ago", () => {
    expect(several("A 2025-01-01", "B 2025-01-02", "A 2026-11-09")).toBe(true);
  });
  it("another computer has an entry of the last 30 days: yes", () => {
    expect(several("B 2026-10-20", "A 2026-11-09")).toBe(true);
  });
  it("another computer whose first entry is old and whose last is of these 30 days: yes", () => {
    expect(several("B 2026-01-01", "A 2026-11-10", "B 2026-11-09")).toBe(true);
  });
  it("another computer is there and this one has no entry yet: yes", () => {
    expect(several("B 2024-10-20")).toBe(true);
  });
  it("this computer replaced an older one more than 30 days ago: no", () => {
    expect(several("B 2026-09-01", "A 2026-09-02", "A 2026-11-09")).toBe(false);
  });
  it("a line that is no entry, or has no device or no time, counts for nothing", () => {
    const core = { device: "A", devices: new Map(), clock: () => new Date(NOW) } as unknown as RepoCore;
    noteDevices(core, [null, { at: NOW } as AuditEvent, { device: "B", at: "never" } as AuditEvent, { device: "B" } as AuditEvent]);
    expect(severalComputers(core)).toBe(false);
  });
});
