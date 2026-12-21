import { dependentParentOf, resolveStyle } from "@ao/core";
import { bundledCslLoader, citationPressure, libraryCslLoader } from "../citation/custom-styles.js";
import { HelperBudget, stringBytes } from "../citation/sandbox-input.js";
import type { Library } from "../library.js";

/**
 * Estimates for retained, fixed-depth citation records only. Fields are known, shared keys.
 * Include array capacity, string headers and space for optional properties in addition to
 * two bytes per code unit. Don't walk whole source files (e.g. free-form field evidence).
 */
export function recordBytes(value: unknown): number {
  if (typeof value === "string") return 24 + value.length * 2;
  if (!value || typeof value !== "object") return 0;
  let n = 64;
  if (Array.isArray(value)) {
    for (const entry of value) n += 16 + recordBytes(entry);
  } else {
    for (const k in value) if (Object.hasOwn(value, k)) n += 16 + recordBytes((value as Record<string, unknown>)[k]);
  }
  return n;
}

/** One consumer from request entry through both the audit and the HTTP write. */
export class CitationConsumer {
  private readonly budget = new HelperBudget();
  private tracking = true;
  private full = false;
  private refusal?: { error: unknown };
  private custom = false;

  constructor(
    private readonly lib: Library, private readonly styleId: string,
    private responseDone?: Promise<void>, requestBytes = 0,
  ) {
    this.reserve(4096 + Math.max(0, requestBytes));
    // The route skips serialization once closed. Keep the work and write charges until finish().
    const closed = () => { this.responseDone = undefined; };
    void responseDone?.then(closed, closed);
  }

  /** Attempt admission before the first await. A failure must not preempt a policy decision. */
  reserve(bytes: number): boolean {
    if (!this.tracking) return true;
    if (this.full) return false;
    try {
      if (bytes !== 0) this.budget.grow(bytes);
      return true;
    } catch {
      this.full = true;
      return false;
    }
  }

  /** Never probe a style for an empty or entirely withheld selection. */
  begin(): void {
    try {
      const base = bundledCslLoader();
      const xml = base.styleXml(this.styleId);
      const parent = xml === undefined ? undefined : dependentParentOf(xml);
      // Only exact bundled ids have priority. A renamed id can be shadowed by an imported file.
      if (xml !== undefined && (parent === undefined || base.styleXml(parent) !== undefined)) {
        this.tracking = false;
        this.budget.release();
      }
    } catch {
      // Leave installation errors to normal resolution after the participant checks.
    }
  }

  get bundled(): boolean {
    return !this.tracking;
  }

  /** On refusal the caller may still check a record, but must not keep it. */
  async retain(bytes: number): Promise<boolean> {
    if (this.reserve(bytes)) return true;
    if (this.refusal) return false;
    try {
      // A dependent file can name a bundled parent. Only that renderer can still proceed.
      if (!resolveStyle(this.styleId, await libraryCslLoader(this.lib)).custom) {
        this.tracking = false;
        this.budget.release();
        return true;
      }
      this.refusal = { error: citationPressure() };
    } catch (error) {
      this.refusal = { error };
    }
    return false;
  }

  /** Check only after all source decisions and participant refusals have taken priority. */
  check(): void {
    if (this.refusal) throw this.refusal.error;
  }

  /** Invoked only for a resolved sandbox render. The pool transfers the decoded reply here. */
  readonly handoff = (): HelperBudget => {
    if (!this.tracking || this.full) throw citationPressure();
    this.custom = true;
    return this.budget;
  };

  format(bytes: number): void {
    if (!this.custom) return;
    try {
      this.budget.grow(bytes);
    } catch {
      throw citationPressure();
    }
  }

  formatted(bytes: number): void {
    if (this.custom) this.budget.shrink(bytes);
  }

  /** FileHandle.writeFile encodes UTF-8. HTTP serialization and its write follow the file write. */
  output(content: string, file: boolean): void {
    if (!this.custom) return;
    const write = file ? Buffer.byteLength(content) : 0;
    // Fastify's JSON and socket copies, including paths, notes and framing. Count escapes
    // before either the successful audit or the atomic write, without allocating the JSON.
    const http = this.responseDone ? 64 * 1024 + 3 * stringBytes(content, Number.MAX_SAFE_INTEGER) : 0;
    this.format(Math.max(write, http));
  }

  finish(): void {
    const release = () => this.budget.release();
    if (this.responseDone) void this.responseDone.then(release, release);
    else release();
  }
}
