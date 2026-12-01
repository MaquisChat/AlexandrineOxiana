import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { RecheckProgress } from "../api/verification";
import { useProjectRecheck } from "./RecheckProject";

const ev = (o: Partial<RecheckProgress> = {}): RecheckProgress => ({ kind: "recheck", jobId: "job-1", projectId: "p1", done: 3, total: 10, finished: false, ...o });

describe("useProjectRecheck", () => {
  // R767 (Minor 6, FR-717): the live finish event and the reconnect's "none running" answer both handled before React
  // renders again: the finish, with its tallies, is kept — never replaced by "no longer running".
  it("FR-717 (R767): a finish event and the reconnect's answer that none runs, handled before a render: the finish with its tallies stays", async () => {
    let release!: (v: { running: null }) => void;
    const answer = new Promise<{ running: null }>((r) => (release = r));
    onTestFinished(() => release({ running: null }));
    const recheckState = vi.fn().mockReturnValueOnce(answer);
    const onFinished = vi.fn();
    const api = { verification: { recheckProject: vi.fn(), recheckState } };
    const { result } = renderHook(() => useProjectRecheck(api as never, { onFinished, onLocked: vi.fn() }));
    act(() => result.current.onEvent(ev()));
    expect(result.current.jobs.p1).toEqual({ state: "running", jobId: "job-1", done: 3, total: 10 });
    // The stream reconnected: the service is asked again; its answer is held.
    let asked!: Promise<void>;
    act(() => {
      asked = result.current.ask("p1", () => true, { again: true });
    });
    await act(async () => {
      result.current.onEvent(ev({ done: 10, finished: true, changed: 2, failed: 1 }));
      release({ running: null });
      await asked;
    });
    expect(result.current.jobs.p1).toEqual({ state: "finished", total: 10, changed: 2, failed: 1 });
    expect(onFinished).toHaveBeenCalledTimes(1);
  });
});
