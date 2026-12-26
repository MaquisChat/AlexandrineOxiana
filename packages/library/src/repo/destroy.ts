/**
 * Destroying raw data under the project's retention rule (spec 6.3(5), R90 d), the part inside the
 * repository: one governed change (`delete`, op `retention.destroy`; R26 write-ahead marker, change
 * log, audit) that
 *   - moves each file to the transaction's trash with `destroy`: restored on rollback, overwritten
 *     and removed once committed (a crash after the commit finishes it on the next open);
 *   - marks the assets `destroyed` in source.json (the record, with its path and sha256, stays as
 *     evidence) and drops their pending viewing proxies;
 *   - overwrites and removes stray copies of the files left in `.tmp/trash-*` by earlier
 *     interrupted changes (orphans: no transaction can restore them);
 *   - writes the destruction certificate `retention/destruction-<YYYY-MM-DD HHmm>.json` (0600;
 *     `.json.enc`, sealed with the project key, in an encrypted project).
 * The change's own audit event (the commit point) names the certificate, its sha256 and the
 * backups that hold the destroyed files (R147): which backups must go is decided once, here, and
 * recorded where it cannot be edited quietly. It also names the destroyed assets by id
 * (`destroyedAssets`; ids only: no file name, no fingerprint of a file's content), so what a
 * restore must never bring back is known from the audit log itself, whatever becomes of the
 * certificate file (R174 d). The certificate is never rewritten afterwards: later
 * facts are amendment files beside it (`amendDestruction`), each written in a governed change whose
 * audit event carries the amendment's sha256 and what it reports.
 */
import { createHash } from "node:crypto";
import type { Asset, SourceFile } from "@ao/core";
import { withCollisionSuffix } from "@ao/core";
import { shredPath, type FileId } from "../fs/shred.js";
import { readExtractedText, textAtDestruction } from "../index/load.js";
import { effectivePolicy, parseGovernance } from "@ao/core";
import { isDue } from "../retention-date.js";
import { DestroyPlanStaleError, InvalidInputError, NotFoundError } from "./errors.js";
import { destroyDay } from "./destroy-day.js";
import { readGovernance } from "./governance-edit.js";
import type { ProjectState } from "./state.js";
import { foldName, namesIn } from "./io.js";
import { runMutation } from "./mutate.js";
import { maybeCrash } from "./seams.js";
import { markRebuildsOvertaken, rebuildDiscardsSettled, rebuildSwapsSettled, shredIndexCopies } from "../index/rebuild.js";
import { readSourceFile, writeSourceFile } from "./sources.js";
import type { RepoCore } from "./state.js";

/** A destruction certificate's file name (in the project's `retention` folder). */
export const DESTRUCTION_CERTIFICATE = /^destruction-\d{4}-\d{2}-\d{2} \d{4}(?: \(\d+\))?\.json(?:\.enc)?$/u;

/** A certificate or an amendment as written to its file (also the text its sha256 is taken of, sealed or not). */
export const certificateText = (c: Record<string, unknown>) => `${JSON.stringify(c, null, 2)}\n`;

const sha256Of = (text: string) => createHash("sha256").update(text).digest("hex");

/** `<certificate without .json[.enc]>.amendment-<n>.json[.enc]`: an amendment's file name, beside its certificate. */
export function amendmentName(certificate: string, n: number): string {
  const enc = certificate.endsWith(".enc");
  const stem = certificate.replace(/\.json(?:\.enc)?$/u, "");
  return `${stem}.amendment-${n}.json${enc ? ".enc" : ""}`;
}

/** The number of an amendment file of `certificate` (undefined: not one). */
export function amendmentNumber(certificate: string, name: string): number | undefined {
  const stem = certificate.replace(/\.json(?:\.enc)?$/u, "");
  if (!name.startsWith(`${stem}.amendment-`)) return undefined;
  const m = /^(\d+)\.json(?:\.enc)?$/u.exec(name.slice(stem.length + ".amendment-".length));
  return m ? Number(m[1]) : undefined;
}

/**
 * What goes with destroyed originals (R90 d, FR-832 R859 1): the one rule, used by the planner (retention.ts) and by
 * the check inside the change. Of `assets` (one source's), the ids of `originals`, their viewing proxies always, and
 * with `includeDerived` every other derived file of them — and, either way, what derives from those in turn. Never a
 * linked file (it lives outside the library) and never a file already destroyed. A linked derived file is walked
 * through without being taken (R864 4): what derives from it inside the library goes by the same rule.
 */
export function goesWithDestroyed(assets: readonly Asset[], originals: ReadonlySet<string>, includeDerived: boolean): Set<string> {
  const set = new Set(originals);
  const reached = new Set(originals);
  for (let grew = true; grew; ) {
    grew = false;
    for (const a of assets) {
      if (reached.has(a.id) || a.status === "destroyed" || a.role !== "derived") continue;
      if (!a.derivation?.parents.some((p) => reached.has(p))) continue;
      if (a.kind === "proxy" || includeDerived) {
        reached.add(a.id);
        if (!a.linked) set.add(a.id);
        grew = true;
      }
    }
  }
  return set;
}

export interface DestroyPlanItem {
  sourceId: string;
  /** Every asset to destroy in that source (originals, their proxies, derived text when asked). */
  assetIds: string[];
}

export interface DestroyInput {
  plan: DestroyPlanItem[];
  /**
   * Whether the plan takes every derived file of its originals, not only their proxies (FR-832): the change applies
   * `goesWithDestroyed` again to each planned source as it is then, its roots the plan's originals; a live file it
   * names that the plan does not hold makes the plan stale (DestroyPlanStaleError, nothing written).
   */
  includeDerived: boolean;
  /** Absolute paths of stray copies in `.tmp/trash-*` to overwrite and remove, each with the identity found when it was collected (FR-851). */
  strayCopies: Array<{ path: string; seen: FileId }>;
  /** File name stem of the certificate for the change's time, e.g. "destruction-2026-12-02 1015". */
  certificateStem: (at: Date) => string;
  /** The certificate's content, given the destroyed assets as recorded (before marking). */
  certificate: (destroyed: Array<{ asset: Asset; sourceId: string }>, at: string) => Record<string, unknown>;
  /**
   * The backups (library-relative, `Backups/<file>`) decided now to hold the destroyed files
   * (`toRemove`), and those that could not be read and may hold them (`unreadable`): recorded in the
   * change's audit event (R147).
   */
  backups: { toRemove: string[]; unreadable: string[] };
  /**
   * The old copies of the library left by a move that still hold the destroyed files, by the id of
   * this computer's record of each (never a path), and whether that list could not be read
   * (R379): recorded in the change's audit event when there is anything to say, as the backups are.
   */
  oldCopies?: { notDestroyed: Array<{ id: string; movedAt: string; moveId: string }>; unchecked: boolean };
  /**
   * Destroy only what is due (R117): checked inside the change against the rules as they are then
   * — the retention date has passed in `tz` at `now`, and each of `originals` is an original of an
   * identifiable source. Otherwise nothing is destroyed (InvalidInputError).
   */
  onlyDue?: { now: Date; tz: string; originals: Set<string> };
}

export async function destroyAssets(
  core: RepoCore,
  projectId: string,
  input: DestroyInput,
): Promise<{ certificateRel: string; certificate: Record<string, unknown>; certificateSha256: string; at: string; destroyed: Asset[] }> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  /** What the commit event says of the certificate and the backups (known once the certificate is written). */
  let recorded: Record<string, unknown> = {};
  let allowRetry!: () => void;
  const retryAllowed = new Promise<void>((resolve) => { allowRetry = resolve; });
  const out = await runMutation(
    core,
    projectId,
    { action: "delete" },
    async (tx) => {
      if (input.onlyDue) await assertDue(core, projectId, st, input.onlyDue, input.plan);
      // Every planned source as it is now, checked against the plan before anything is touched.
      const current: SourceFile[] = [];
      for (const item of input.plan) {
        const cur: SourceFile = await readSourceFile(core, st, item.sourceId);
        for (const id of item.assetIds) if (!cur.assets.some((a) => a.id === id)) throw new NotFoundError("Asset", id);
        current.push(cur);
      }
      // FR-832 (R859 2): a file stored after the plan was made that goes with a planned original (background work: the
      // OCR queue, a page's text job) makes the plan stale.
      for (const [i, item] of input.plan.entries()) {
        const cur = current[i]!;
        const wanted = new Set(item.assetIds);
        const originals = new Set(cur.assets.filter((a) => wanted.has(a.id) && a.role === "original").map((a) => a.id));
        for (const id of goesWithDestroyed(cur.assets, originals, input.includeDerived)) if (!wanted.has(id)) throw new DestroyPlanStaleError();
      }
      // R871: at the commit (before the re-index below), a rebuild pass running now has read what is destroyed here:
      // it is marked overtaken and never becomes the index. A pass already putting its file in place is waited for,
      // so the re-index writes into the index then in place.
      // R880: the passes it overtakes are stopped at their next check; the first index hook waits (at most
      // REBUILD_DISCARD_WAIT_MS) until they have overwritten their files, so none holds the text when this returns.
      let overtook: Promise<void>[] = [];
      tx.onCommit(() => {
        overtook = markRebuildsOvertaken(core.root, retryAllowed);
      });
      tx.index(async () => {
        // At the discard bound, the next walk can proceed even if an index hook is still running.
        if (!(await rebuildDiscardsSettled(overtook))) allowRetry();
        await rebuildSwapsSettled(core.root);
      });
      const destroyed: Array<{ asset: Asset; sourceId: string }> = [];
      for (const [i, item] of input.plan.entries()) {
        const cur = current[i]!;
        const wanted = new Set(item.assetIds);
        for (const a of cur.assets) {
          if (!wanted.has(a.id) || a.status === "destroyed" || a.linked) continue;
          if (await tx.exists(a.path)) await tx.destroy(a.path);
          destroyed.push({ asset: a, sourceId: item.sourceId });
        }
        const assets = cur.assets.map((a) => (wanted.has(a.id) && a.status !== "destroyed" && !a.linked ? { ...a, status: "destroyed" as const, destroyedAt: tx.at } : a));
        const pending = (cur.pendingProxies ?? []).filter((j) => !wanted.has(j.assetId));
        const sf: SourceFile = { ...cur, source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor }, assets };
        if (cur.pendingProxies) {
          if (pending.length) sf.pendingProxies = pending;
          else delete sf.pendingProxies;
        }
        // FR-832 (R864 6): the pending OCR entries of the files destroyed here go too, failed or not.
        const gone = new Set(assets.filter((a, j) => a !== cur.assets[j]).map((a) => a.id));
        const ocr = (cur.pendingOcr ?? []).filter((j) => !gone.has(j.assetId));
        if (cur.pendingOcr) {
          if (ocr.length) sf.pendingOcr = ocr;
          else delete sf.pendingOcr;
        }
        const written = await writeSourceFile(core, tx, sf);
        for (const a of cur.assets) {
          const after = assets.find((x) => x.id === a.id)!;
          if (after !== a) tx.record("asset", a.id, a, after);
        }
        // R863 3: the re-index carries an explicit text — what can be read of the source's LIVE text files once the change
        // has committed (the destroyed ones are never read), else the empty text. Never "keep what the index holds":
        // destroyed words cannot ride along on another file that cannot be read now (the next re-index brings that back).
        tx.index(async (sink) => sink.indexSource(written, textAtDestruction(await readExtractedText(core.root, sf, keyOf(core, st)))));
      }
      // R868 1: once the sources are re-indexed, the index's log is emptied into its file, so the destroyed text is in
      // no byte of library.sqlite, -wal or -shm when the destruction returns (a busy log: made at the close or next open).
      tx.index(async (sink) => {
        maybeCrash("before-index-checkpoint");
        await sink.checkpointLog?.();
      });
      // Orphan copies in the scratch space (not part of any transaction that could restore them).
      // FR-851: only the file found then (a folder on its path swapped meanwhile is refused; the change fails, nothing committed).
      for (const s of input.strayCopies) await shredPath(s.path, s.seen);
      const dir = `${st.rel}/retention`;
      await tx.mkdir(dir);
      const taken = await namesIn(core.abs(dir));
      // Sealed in an encrypted project (R92): readable when it is unlocked.
      const name = withCollisionSuffix(`${input.certificateStem(tx.now)}.json${tx.encrypted ? ".enc" : ""}`, (n) => taken.has(foldName(n)));
      const certificate = input.certificate(destroyed, tx.at);
      const rel = `${dir}/${name}`;
      const text = certificateText(certificate);
      const certificateSha256 = sha256Of(text);
      await tx.writeFile(rel, text, tx.encrypted ? { encrypt: true } : { mode: 0o600 });
      recorded = {
        certificate: name,
        certificateSha256,
        backupsToRemove: [...input.backups.toRemove],
        backupsUnreadable: [...input.backups.unreadable],
        destroyedAssets: destroyed.map((d) => d.asset.id),
        ...(input.oldCopies?.notDestroyed.length ? { oldCopiesNotDestroyed: input.oldCopies.notDestroyed.map((c) => ({ ...c })) } : {}),
        ...(input.oldCopies?.unchecked ? { oldCopiesUnchecked: true } : {}),
      };
      return { certificateRel: rel, certificate, certificateSha256, at: tx.at, destroyed: destroyed.map((d) => d.asset) };
    },
    { op: "retention.destroy", entity: { type: "project", id: projectId }, auditDetails: () => recorded },
  ).finally(allowRetry);
  // R868 3: every destruction, once committed, overwrites and removes the index's kept-aside copies (they can hold the
  // destroyed text). Not part of the change: the certificate and the audit entry do not mention them.
  await shredIndexCopies(core.root);
  return out;
}

export interface AmendInput {
  /** The certificate's file name in the project's `retention` folder, and its sha256 as recorded at the destruction. */
  certificate: string;
  certificateSha256: string;
  /** 1 for the first amendment of the certificate, and so on. */
  number: number;
  /** The amendment's content. */
  content: Record<string, unknown>;
  /** What the change's audit event says besides the certificate and the amendment's name and sha256. */
  facts: Record<string, unknown>;
}

/**
 * Writes an amendment beside a destruction certificate (R147): a new file, never over an existing
 * one, in one governed change (`delete`, op `retention.backups`; R26 write-ahead marker). The
 * change's audit event carries the amendment's name and sha256 and `facts`: the file and its record
 * in the audit log exist together or not at all.
 */
export async function amendDestruction(core: RepoCore, projectId: string, input: AmendInput): Promise<{ amendmentRel: string; name: string; sha256: string }> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  if (!DESTRUCTION_CERTIFICATE.test(input.certificate)) throw new InvalidInputError("Not the name of a destruction certificate");
  const name = amendmentName(input.certificate, input.number);
  const rel = `${st.rel}/retention/${name}`;
  const text = certificateText(input.content);
  const sha256 = sha256Of(text);
  return runMutation(
    core,
    projectId,
    { action: "delete" },
    async (tx) => {
      // Never rewritten, never replaced: a file already under this name is not the app's own record.
      if (await tx.exists(rel)) throw new InvalidInputError("A file with this amendment's name already exists; nothing was written over it");
      await tx.mkdir(`${st.rel}/retention`);
      await tx.writeFile(rel, text, name.endsWith(".enc") ? { encrypt: true } : { mode: 0o600 });
      return { amendmentRel: rel, name, sha256 };
    },
    {
      op: "retention.backups",
      entity: { type: "project", id: projectId },
      auditDetails: { certificate: input.certificate, certificateSha256: input.certificateSha256, amendment: name, amendmentSha256: sha256, ...input.facts },
    },
  );
}

/** The project's key when it is encrypted and unlocked now; null otherwise (a sealed file is then not read). */
function keyOf(core: RepoCore, st: ProjectState): { key: Uint8Array; keyId: string } | null {
  if (!core.encrypted(st)) return null;
  try {
    return core.key(st);
  } catch {
    return null; // locked meanwhile
  }
}

const NOT_DUE = "These files are not due for destruction under the project's retention rule now; nothing was destroyed";

async function assertDue(core: RepoCore, projectId: string, st: ProjectState, due: NonNullable<DestroyInput["onlyDue"]>, plan: DestroyPlanItem[]): Promise<void> {
  let date: string | null = null;
  try {
    date = effectivePolicy(parseGovernance((await readGovernance(core, projectId)).yaml)).policy.retention.rawDataDestroyAfter;
  } catch {
    date = null; // unreadable rules: nothing is due
  }
  date = await destroyDay(core, st, date, due.now, due.tz);
  if (!date || !isDue(date, due.now, due.tz)) throw new InvalidInputError(NOT_DUE);
  const seen = new Set<string>();
  for (const item of plan) {
    const sf = await readSourceFile(core, st, item.sourceId);
    for (const a of sf.assets) {
      if (!due.originals.has(a.id)) continue;
      if (a.role !== "original" || !sf.source.provenance.identifiable) throw new InvalidInputError(NOT_DUE);
      seen.add(a.id);
    }
  }
  for (const id of due.originals) if (!seen.has(id)) throw new InvalidInputError(NOT_DUE);
}
