// @vitest-environment node
/**
 * FR-986: `withKeepAlive` calls the browser at an interval while a piece of work waits, so that the browser does not
 * stop the idle worker under it — and no longer than the work waits, nor than the longest time allows.
 *
 * Time is the test's own (fake timers); the numbers are a capture's: every 20 seconds, ten minutes at most.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withKeepAlive } from "./keep-alive.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const WAITS = { every: 20 * SECOND, longest: 10 * MINUTE };

/** A piece of work whose end the test decides. */
function pending<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("withKeepAlive (FR-986)", () => {
  it("makes no call before the first interval is over, then one at each interval while the work waits", async () => {
    const work = pending<string>();
    const call = vi.fn();
    const done = withKeepAlive(() => work.promise, call, WAITS);
    await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
    expect(call).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(call).toHaveBeenCalledTimes(5);
    work.resolve("the answer");
    expect(await done).toBe("the answer");
  });

  it("the calls are under way before the work is started", async () => {
    let timersAtStart: number | undefined;
    const done = withKeepAlive(
      async () => {
        timersAtStart = vi.getTimerCount();
        return "the answer";
      },
      vi.fn(),
      WAITS,
    );
    expect(await done).toBe("the answer");
    expect(timersAtStart).toBe(1);
  });

  it("the work's value is passed through unchanged, and no call is made after it", async () => {
    const work = pending<{ sourceId: string }>();
    const call = vi.fn();
    const done = withKeepAlive(() => work.promise, call, WAITS);
    await vi.advanceTimersByTimeAsync(45 * SECOND);
    expect(call).toHaveBeenCalledTimes(2);
    const value = { sourceId: "s1" };
    work.resolve(value);
    expect(await done).toBe(value);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(call).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the work's error is passed through unchanged, and no call is made after it", async () => {
    const work = pending<string>();
    const call = vi.fn();
    const done = withKeepAlive(() => work.promise, call, WAITS);
    await vi.advanceTimersByTimeAsync(45 * SECOND);
    expect(call).toHaveBeenCalledTimes(2);
    const error = new Error("The app refused it.");
    work.reject(error);
    await expect(done).rejects.toBe(error);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(call).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a work that throws at once: its error is the promise's, and no timer is left", async () => {
    const error = new Error("It could not even begin.");
    const call = vi.fn();
    const done = withKeepAlive<string>(
      () => {
        throw error;
      },
      call,
      WAITS,
    );
    await expect(done).rejects.toBe(error);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(call).toHaveBeenCalledTimes(0);
  });

  it("makes no call once the longest time is over, though the work still waits; the work is left alone", async () => {
    const work = pending<string>();
    const call = vi.fn();
    const done = withKeepAlive(() => work.promise, call, WAITS);
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 20 * SECOND);
    expect(call).toHaveBeenCalledTimes(29);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    // The ten minutes are over: no call at that moment, none later, and no timer left running for nothing.
    expect(call).toHaveBeenCalledTimes(29);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(call).toHaveBeenCalledTimes(29);
    work.resolve("a late answer");
    expect(await done).toBe("a late answer");
  });

  it("each work has the longest time of its own: one that begins nine minutes into another's wait gets ten minutes of its own", async () => {
    const first = pending<string>();
    const second = pending<string>();
    const firstCall = vi.fn();
    const secondCall = vi.fn();
    const firstDone = withKeepAlive(() => first.promise, firstCall, WAITS);
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(firstCall).toHaveBeenCalledTimes(27);
    const secondDone = withKeepAlive(() => second.promise, secondCall, WAITS);
    await vi.advanceTimersByTimeAsync(1 * MINUTE);
    // The first's ten minutes are over: its 28th and 29th call were made, none at that moment. The second made its first three.
    expect(firstCall).toHaveBeenCalledTimes(29);
    expect(secondCall).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(9 * MINUTE - 20 * SECOND);
    expect(secondCall).toHaveBeenCalledTimes(29);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    // The second's own ten minutes are over.
    expect(secondCall).toHaveBeenCalledTimes(29);
    expect(firstCall).toHaveBeenCalledTimes(29);
    expect(vi.getTimerCount()).toBe(0);
    first.resolve("the first answer");
    second.resolve("the second answer");
    expect(await firstDone).toBe("the first answer");
    expect(await secondDone).toBe("the second answer");
  });

  it("a longest time that is no whole number of intervals: the calls before it are made, none after", async () => {
    const work = pending<string>();
    const call = vi.fn();
    const done = withKeepAlive(() => work.promise, call, { every: 20 * SECOND, longest: 50 * SECOND });
    await vi.advanceTimersByTimeAsync(40 * SECOND);
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(call).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    work.resolve("the answer");
    expect(await done).toBe("the answer");
  });

  it("a longest time shorter than one interval: no call at all", async () => {
    const work = pending<string>();
    const call = vi.fn();
    const done = withKeepAlive(() => work.promise, call, { every: 20 * SECOND, longest: 10 * SECOND });
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(call).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(0);
    work.resolve("the answer");
    expect(await done).toBe("the answer");
  });
});
