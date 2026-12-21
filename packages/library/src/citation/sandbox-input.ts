import { getHeapStatistics } from "node:v8";

// FR-928 trial allowances for service data. Count external buffers too. Check
// actual V8 headroom separately, since other work also uses the service heap.
const MiB = 1024 * 1024;
const IN_FLIGHT_LIMIT = 384 * MiB;
const HEADROOM = 128 * MiB;
let inFlight = 0;

export function helperUsage(): number {
  return inFlight;
}

/** Keep a charge until all of its work and writes have finished, including on disconnect. */
export class HelperBudget {
  #bytes = 0;
  #released = false;

  grow(bytes: number): void {
    if (this.#released || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > IN_FLIGHT_LIMIT - inFlight) throw new Error();
    if (bytes + HEADROOM > getHeapStatistics().total_available_size) throw new Error();
    this.#bytes += bytes;
    inFlight += bytes;
  }

  shrink(bytes: number): void {
    if (this.#released || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.#bytes) throw new Error();
    this.#bytes -= bytes;
    inFlight -= bytes;
  }

  release(): void {
    if (this.#released) return;
    this.shrink(this.#bytes);
    this.#released = true;
  }
}

export function reserveHelperBytes(bytes: number): () => void {
  const budget = new HelperBudget();
  budget.grow(bytes);
  return () => budget.release();
}
