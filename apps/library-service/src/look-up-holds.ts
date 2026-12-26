/**
 * Decision 31 (c): the lookup client's holds as the service reads them for "Look up again" — the ONE rule the queue's
 * `lookUp` (routes/review.ts, R600 I1) and the automatic pass (state.ts, R608 n3) both apply.
 */
import { serviceHeldUntil, type HttpClient } from "@ao/library";

/**
 * Per service of a lookup, until when (ms) it is not asked, or undefined: the lookup client's hold (R411) and, for a
 * title, the pause of OpenAlex's spent allowance (FR-1039) — the library's `serviceHeldUntil`.
 */
export type HeldUntil = (service: string, l: { identifier?: string }) => number | undefined;

export const heldBy =
  (http: HttpClient, now: number): HeldUntil =>
  (service, l) =>
    serviceHeldUntil(http, service, l, now);

/** Until when (ms) a lookup waits for the client's holds: the latest of them when EVERY one of its services is held, else undefined. */
export function lookupHeldUntil(l: { services: readonly string[]; identifier?: string }, held: HeldUntil): number | undefined {
  const hs = l.services.map((s) => held(s, l));
  return hs.length > 0 && hs.every((h) => h !== undefined) ? Math.max(...(hs as number[])) : undefined;
}
