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

/** One consumer from the first permitted source through both the audit and the HTTP write. */
export class CitationConsumer {
  private readonly budget = new HelperBudget();
  private tracking = true;
  private custom = false;

  constructor(
    private readonly lib: Library, private readonly styleId: string,
    private responseDone?: Promise<void>, private readonly requestBytes = 0,
  ) {
    // The route skips serialization once closed. Keep the work and write charges until finish().
    const closed = () => { this.responseDone = undefined; };
    void responseDone?.then(closed, closed);
  }

  /** Never probe a style for an empty or entirely withheld selection. */
  async begin(ids: string[]): Promise<void> {
    try {
      const base = bundledCslLoader();
      const xml = base.styleXml(this.styleId);
      const parent = xml === undefined ? undefined : dependentParentOf(xml);
      // Only exact bundled ids have priority. A renamed id can be shadowed by an imported file.
      if (xml !== undefined && (parent === undefined || base.styleXml(parent) !== undefined)) {
        this.tracking = false;
        return;
      }
    } catch {
      // Leave installation errors to normal resolution after the participant checks.
    }
    // Original request, selection, de-duplication set, source map and arrays, plus overhead.
    let bytes = 4096 + Math.max(0, this.requestBytes);
    for (const id of ids) bytes += 160 + 2 * id.length;
    await this.retain(bytes);
  }

  async retain(bytes: number): Promise<void> {
    if (!this.tracking) return;
    try {
      this.budget.grow(bytes);
    } catch {
      // A dependent file can name a bundled parent. Check the actual renderer on pressure
      // before refusing. Leave unknown styles and installation errors to normal resolution.
      if (resolveStyle(this.styleId, await libraryCslLoader(this.lib)).custom) throw citationPressure();
      this.tracking = false;
      this.budget.release();
    }
  }

  drop(bytes: number): void {
    if (this.tracking) this.budget.shrink(bytes);
  }

  /** Invoked only for a resolved sandbox render. The pool transfers the decoded reply here. */
  readonly handoff = (): HelperBudget => {
    if (!this.tracking) throw citationPressure();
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
