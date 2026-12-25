/**
 * FR-978 (R1170): what Ctrl+C does to a running `ao zotero sync`, as the command's own helper keeps it. The run's signal
 * is aborted with the reason its record keeps, and in the same step the batch in hand is cancelled, so that a request
 * to Zotero in the air is cut and not waited for. The three rules are held here without a library; the stops themselves,
 * end to end, are in ../lookup-cache-close.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { syncStop } from "./zotero.js";

describe("FR-978: the stop of `ao zotero sync`", () => {
  it('a stop aborts the run\'s signal with "stopped-by-you", then cancels the batch in hand, in one step', () => {
    const s = syncStop();
    /** Whether the signal was already aborted each time the batch was cancelled. */
    const abortedAtCancel: boolean[] = [];
    const h = { cancel: vi.fn(() => void abortedAtCancel.push(s.signal.aborted)) };
    s.onBatch("p", h);
    expect(h.cancel).not.toHaveBeenCalled();
    expect(s.signal.aborted).toBe(false);
    s.stop();
    expect(s.signal.aborted).toBe(true);
    expect(s.signal.reason).toBe("stopped-by-you");
    expect(abortedAtCancel).toEqual([true]);
  });

  it("a batch that appears after the stop is cancelled as it appears", () => {
    const s = syncStop();
    const h = { cancel: vi.fn() };
    s.stop();
    s.onBatch("p", h);
    expect(h.cancel).toHaveBeenCalledTimes(1);
  });

  it("a batch whose link's run has ended is not cancelled by a later stop; the signal is still aborted", () => {
    const s = syncStop();
    const h = { cancel: vi.fn() };
    s.onBatch("p", h);
    s.linkEnded();
    s.stop();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(s.signal.aborted).toBe(true);
  });
});
