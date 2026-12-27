/**
 * For a page whose route and screen read at the same time with the same limit: here the route's read is given up never,
 * so that the test can let it fail after the screen's read was given up. Of the limits set in one turn, the last is the
 * route's (a child's effects run before its parent's); the others come due as they would.
 */
import { onTestFinished, vi } from "vitest";

export function holdRouteLimit(limit: number): void {
  const real = globalThis.setTimeout;
  let turn: Array<() => void> = [];
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (ms !== limit) return real(fn, ms, ...args);
    if (!turn.length)
      queueMicrotask(() => {
        const set = turn.slice(0, -1);
        turn = [];
        for (const due of set) real(due, limit);
      });
    turn.push(() => fn(...args));
    return 0;
  }) as typeof setTimeout);
  onTestFinished(() => spy.mockRestore());
}
