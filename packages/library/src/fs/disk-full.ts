/**
 * R413 b, c: whether an error is a full disk (or quota), by its code or one it wraps (as causeOf finds codes). Here, below
 * the import and the archive layer alike (R781: the unpacking lets a full disk through unwrapped); `import/bulk/space.ts`
 * re-exports it under its old name.
 */
export function isDiskFull(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (code === "ENOSPC" || code === "EDQUOT") return true;
  }
  return false;
}
