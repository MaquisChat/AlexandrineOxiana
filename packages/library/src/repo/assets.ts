/** Derived assets: new dated files under `derived/`, never overwriting (spec 4.2). */
import { createReadStream, type BigIntStats } from "node:fs";
import { lstat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { decryptStream } from "../crypto/format.js";
import { olderPageParent, pageTextNeeded, PAGE_TEXT_KIND, socialIdentity } from "../capture/page-parent.js";
import { queueUnlistedConflicts, resolveSettledCaptureEntries, type QueuedConflicts } from "./review.js";
import { createHash } from "node:crypto";
import {
  Asset,
  recheckSourceFile,
  type FieldEvidence,
  DEFAULT_GOVERNANCE,
  type AcquiredFrom,
  derivedFileName,
  effectivePolicy,
  encName,
  newId,
  originalFileName,
  parseGovernance,
  withCollisionSuffix,
  type PendingOcr,
  type PendingProxy,
  type Provenance,
  type SourceFile,
} from "@ao/core";
import { CHANGED_MEANWHILE, DerivedTextRefusedError, DestroyedParentError, InvalidInputError, MissingParentError, ProxyRecordRefusedError } from "./errors.js";
import { deepEqual, foldName, mimeFor, readMaybe, takenNames } from "./io.js";
import { runMutation, type RefuseHook, type MutateRequest, type Tx } from "./mutate.js";
import { fileMode, readSourceFile, storeRequest, writeSourceFile } from "./sources.js";
import type { RepoCore } from "./state.js";

export interface DerivedAssetInput {
  /** File to copy (or encrypt) into the source's `derived/` folder. */
  fromPath: string;
  kind: string;
  lang?: string;
  /** Tool/model or "human-edit". */
  tool: string;
  ext: string;
  derivation: NonNullable<Asset["derivation"]>;
  /** `fromPath` is already in this project's encrypted format (e.g. a media worker output). */
  fromEncrypted?: boolean;
  metadata?: Asset["metadata"];
}

/** Ruling R847 (5): the longest derived text `addDerivedText` stores, in UTF-16 units (PAGE_TEXT_MAX_CHARS is this). */
export const DERIVED_TEXT_MAX_CHARS = 1_000_000;

/**
 * A derived text made in memory (stage 2: a saved page's text, kind `page-text`), stored as plain UTF-8 `.txt`. Its
 * bytes are written by the change itself (`Tx.writeFile`, sealed in an encrypted project): never a temporary file.
 */
export interface DerivedTextInput {
  text: string;
  kind: string;
  /** Tool or method (e.g. "readability", "whole-page"). */
  tool: string;
  derivation: NonNullable<Asset["derivation"]>;
}

/** A later original added to an existing source, e.g. a new dated platform-metadata snapshot. */
export interface OriginalAssetInput {
  fromPath: string;
  kind: string;
  ext: string;
  /** MIME type, e.g. the sniffed one (default: from the extension). */
  mime?: string;
  /** Distinguishes the file name from the source's other originals, e.g. "platform-metadata 2026-11-10 0930". */
  label: string;
  fromEncrypted?: boolean;
  metadata?: Asset["metadata"];
  /** Find and acquire (F11): how the file was got, kept on the asset (set once, here). */
  acquired?: AcquiredFrom;
  /** Open `fromPath` without following a link at its own name (FR-623, as `createSourceRefusing`'s inputs). */
  noFollow?: boolean;
}

export async function addDerivedAsset(
  core: RepoCore,
  projectId: string,
  sourceId: string,
  input: DerivedAssetInput,
  /**
   * Package-internal (R83, R85): the pending proxy (source.json `pendingProxies` id) this asset
   * completes, removed in the same change; refused (ProxyRecordRefusedError) when that entry is
   * gone, or when the project's location rule is now stricter than `location`, the rule the proxy
   * was checked against.
   */
  internal: { completesPendingProxy?: string; location?: LocationMode; completesPendingOcr?: string } = {},
): Promise<Asset> {
  return (await deriveAssets(core, projectId, sourceId, [input], internal))[0]!;
}

/**
 * A derived text of one source in ONE governed, audited change (`asset.derive`), as `addDerivedAsset`: the same parent
 * checks, file name, mode, audit entry and index work; the bytes are written inside the change, sealed with the project's
 * key in an encrypted project, and the recorded hash is that of the plain UTF-8 bytes.
 */
export async function addDerivedText(core: RepoCore, projectId: string, sourceId: string, input: DerivedTextInput, signal?: AbortSignal): Promise<Asset> {
  // Ruling R847 (5): refused before the change begins — nothing written, no audit entry; a long text is not cut here.
  if (input.text.length === 0) throw new DerivedTextRefusedError("EMPTY");
  if (input.text.length > DERIVED_TEXT_MAX_CHARS) throw new DerivedTextRefusedError("TOO_LONG");
  return (await deriveAssets(core, projectId, sourceId, [{ ...input, ext: "txt" }], { signal }))[0]!;
}

/**
 * Several derived assets of one source in ONE governed, audited change (FR-393, R464 c: a
 * transcript's WebVTT and segments file): crash-safe through the transaction marker like every
 * change (R26), so a lock, a failure or a crash leaves all of them or none. One `store` entry,
 * whose details name each file by its asset id and extension (ids and kinds only, R177).
 */
export async function addDerivedAssets(core: RepoCore, projectId: string, sourceId: string, inputs: DerivedAssetInput[]): Promise<Asset[]> {
  if (inputs.length === 0) return [];
  return deriveAssets(core, projectId, sourceId, inputs, {});
}

/** A press or an automatic post extraction supplies this. No source fields can be patched through this path. */
export interface SavedPage {
  social: ReturnType<typeof socialIdentity>;
  parent: Asset;
  folder: string;
  seen: BigIntStats;
  input: DerivedTextInput;
  evidence: FieldEvidence[];
  signal: AbortSignal;
}

class PageGone extends Error {}
class PageChanged extends Error {}

async function checkPageOriginal(core: RepoCore, page: SavedPage): Promise<void> {
  page.signal.throwIfAborted();
  const now = await lstat(core.abs(page.parent.path), { bigint: true }).catch(() => undefined);
  page.signal.throwIfAborted();
  if (!now?.isFile() || now.nlink !== 1n || now.dev !== page.seen.dev || now.ino !== page.seen.ino ||
      now.ctimeNs !== page.seen.ctimeNs || now.size !== page.seen.size) throw new PageChanged();
}

export async function addSavedPage(core: RepoCore, projectId: string, sourceId: string, page: SavedPage): Promise<"added" | "gone" | "unreadable"> {
  const { text } = page.input;
  if (!text || text.length > DERIVED_TEXT_MAX_CHARS) return "unreadable";
  try {
    await deriveAssets(core, projectId, sourceId, [{ ...page.input, ext: "txt" }], { page });
    return "added";
  } catch (err) {
    if (err instanceof PageGone) return "gone";
    if (err instanceof PageChanged) return "unreadable";
    throw err;
  }
}

/** A file to copy in, or a text to write (`addDerivedText`). */
type DeriveInput = DerivedAssetInput | (DerivedTextInput & { ext: string; lang?: undefined; metadata?: undefined });

async function deriveAssets(
  core: RepoCore,
  projectId: string,
  sourceId: string,
  inputs: DeriveInput[],
  internal: { completesPendingProxy?: string; location?: LocationMode; completesPendingOcr?: string; page?: SavedPage; signal?: AbortSignal },
): Promise<Asset[]> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const page = internal.page;
  const signal = page?.signal ?? internal.signal;
  signal?.throwIfAborted();
  const current = await readSourceFile(core, st, sourceId);
  signal?.throwIfAborted();
  const made: Asset[] = [];
  let queued: QueuedConflicts[] = [];
  let resolved: string[] = [];
  return runMutation(
    core,
    projectId,
    storeRequest(current.source.provenance),
    async (tx) => {
      const cur = await readSourceFile(core, st, sourceId);
      signal?.throwIfAborted();
      if (page) {
        const parent = olderPageParent(cur);
        if (!parent || !deepEqual(parent, page.parent) || !deepEqual(socialIdentity(cur), page.social)) throw new PageGone();
        if (tx.state !== st || st.sources.get(sourceId) !== page.folder || cur.source.folder !== page.folder ||
            cur.source.id !== sourceId || !cur.source.projectIds.includes(projectId) ||
            cur.source.provenance.fileHashes[parent.id] !== parent.sha256 || !deepEqual(cur.source.provenance, current.source.provenance)) throw new PageChanged();
        await checkPageOriginal(core, page);
      }
      // A derived asset's parents must still exist (e.g. not removed by an import's undo, R85 I1).
      for (const input of inputs) {
        for (const parent of input.derivation.parents) {
          const found = cur.assets.find((a) => a.id === parent);
          if (!found || found.status === "destroyed") {
            if (internal.completesPendingProxy) throw new ProxyRecordRefusedError("ORIGINAL_GONE");
            // Nothing may be derived again from destroyed raw data (R92 I4).
            throw found ? new DestroyedParentError(parent) : new MissingParentError(parent);
          }
        }
      }
      // A press may have won, or the researcher may have changed the source type during extraction.
      const single = inputs.length === 1 ? inputs[0] : undefined;
      if (!page && single && "text" in single && single.kind === PAGE_TEXT_KIND && single.derivation.triggeredBy === "capture" &&
          (cur.source.provenance.captureMethod === "browser_capture" || cur.source.provenance.captureMethod === "page_fetch") &&
          (cur.source.type !== "webpage" || pageTextNeeded(cur)?.id !== single.derivation.parents[0])) throw new PageGone();
      if (internal.completesPendingProxy) {
        // Recorded once (R85 I2), and only if it satisfies the rule as it is now (R85 C1).
        if (!(cur.pendingProxies ?? []).some((j) => j.id === internal.completesPendingProxy && !j.failed)) throw new ProxyRecordRefusedError("ALREADY_RECORDED");
        const now = await currentLocationMode(core, st.rel);
        if (stricterLocation(now, internal.location ?? "keep") !== (internal.location ?? "keep")) throw new ProxyRecordRefusedError("RULE_CHANGED");
      }
      if (internal.completesPendingOcr && !(cur.pendingOcr ?? []).some((j) => j.id === internal.completesPendingOcr && !j.failed)) {
        throw new ProxyRecordRefusedError("ALREADY_RECORDED");
      }
      const folder = cur.source.folder;
      // The folder name is already pseudonymized; drop its "[id]" (and any collision suffix).
      const folderName = folder.slice(folder.lastIndexOf("/") + 1);
      const sourceName = folderName.replace(/\s*\[[^\]]*\](?: \(\d+\))?\s*$/, "");
      const dir = `${folder}/derived`;
      await tx.mkdir(dir);
      const taken = await takenNames(core.root, dir, cur.assets);
      const identifiable = cur.source.provenance.identifiable;
      for (const input of inputs) {
        let name = derivedFileName({
          sourceName,
          kind: input.kind,
          ...(input.lang ? { lang: input.lang } : {}),
          tool: input.tool,
          modified: tx.now,
          ext: input.ext,
          tz: core.zoneOf(st.project),
        });
        if (tx.encrypted) name = encName(name);
        name = withCollisionSuffix(name, (n) => taken.has(foldName(n)));
        taken.add(foldName(name)); // the next file of this change never takes the same name
        const rel = `${dir}/${name}`;
        let sha256: string;
        let bytes: number;
        if ("text" in input) {
          // A text made in memory: written by the change, sealed in an encrypted project (never a plain temporary file).
          const plain = Buffer.from(input.text, "utf8");
          // Ruling R847 (7): the path is not in the message (it holds the source's folder name).
          if (await tx.exists(rel)) throw new Error("refusing to overwrite an existing derived file");
          await tx.writeFile(rel, plain, { encrypt: tx.encrypted, mode: fileMode(core, st, identifiable) });
          sha256 = createHash("sha256").update(plain).digest("hex");
          bytes = plain.length;
        } else {
          if (input.fromEncrypted && !tx.encrypted) throw new TypeError("an encrypted input file needs an encrypted project");
          ({ sha256, bytes } = await tx.copyFile(input.fromPath, rel, {
            encrypt: tx.encrypted,
            mode: fileMode(core, st, identifiable),
            ...(input.fromEncrypted ? { sourceEncrypted: true } : {}),
          }));
        }
        made.push(
          Asset.parse({
            id: newId(),
            sourceId,
            role: "derived",
            kind: input.kind,
            path: rel,
            encrypted: tx.encrypted,
            sha256,
            bytes,
            mime: mimeFor(input.ext.replace(/^\.+/, "")),
            derivation: input.derivation,
            ...(input.metadata ? { metadata: input.metadata } : {}),
          }),
        );
      }
      tx.entity("asset", made[0]!.id);
      const sf: SourceFile = { ...cur, source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor }, assets: [...cur.assets, ...made] };
      if (internal.completesPendingProxy) withPending(sf, (cur.pendingProxies ?? []).filter((j) => j.id !== internal.completesPendingProxy));
      if (internal.completesPendingOcr) withPendingOcr(sf, (cur.pendingOcr ?? []).filter((j) => j.id !== internal.completesPendingOcr));
      // A blank may be a deliberate clearing. Record declarations only as evidence, preserving
      // the current fields and confirmations. A failed background capture may already have them.
      const fresh = page?.evidence.filter((e) => !cur.fieldEvidence.some((old) =>
        old.field === e.field && deepEqual(old.source, e.source) && deepEqual(old.value, e.value) && old.quote === e.quote));
      if (fresh?.length) {
        sf.fieldEvidence = [...cur.fieldEvidence, ...fresh];
        const report = recheckSourceFile(sf, {}).verification;
        sf.verification = { ...cur.verification };
        for (const { field } of fresh) {
          const checked = report[field];
          if (checked) sf.verification[field] = checked;
        }
      }
      const written = await writeSourceFile(core, tx, sf);
      if (fresh?.length) {
        queued = await queueUnlistedConflicts(core, tx, sf);
        resolved = await resolveSettledCaptureEntries(core, tx, sf, "recheck");
      }
      // The original can be replaced while writing the text, source record or review entries.
      // Fail inside this turn so all of those writes roll back together.
      if (page) await checkPageOriginal(core, page);
      signal?.throwIfAborted();
      for (const asset of made) tx.record("asset", asset.id, null, asset);
      tx.index((sink) => sink.indexSource(written));
      return made;
    },
    // One file: the entry as it always was; several: the entry names each (FR-393).
    {
      op: "asset.derive",
      auditDetails: () => ({
        ...(inputs.length > 1 ? { files: made.map((a, i) => ({ asset: a.id, ext: inputs[i]!.ext })) } : {}),
        ...(queued.length ? { reviewQueued: queued } : {}),
        ...(resolved.length ? { reviewResolved: { entries: resolved, by: "recheck" } } : {}),
      }),
    },
  );
}

export type LocationMode = "keep" | "coarsen" | "strip";
const LOCATION_ORDER: LocationMode[] = ["keep", "coarsen", "strip"];

/** The stricter of two location rules (strip > coarsen > keep). */
export function stricterLocation(a: LocationMode, b: LocationMode): LocationMode {
  return LOCATION_ORDER.indexOf(a) >= LOCATION_ORDER.indexOf(b) ? a : b;
}

/** The project's location rule as its governance.yaml says now (effective policy); unreadable → strip (fail closed). */
export async function currentLocationMode(core: RepoCore, projectRel: string): Promise<LocationMode> {
  try {
    const raw = await readMaybe(core.abs(`${projectRel}/governance.yaml`));
    return effectivePolicy(raw ? parseGovernance(raw.toString("utf8")) : DEFAULT_GOVERNANCE).policy.sharing.locationMetadata;
  } catch {
    return "strip";
  }
}

/** Sets (or, when empty, removes) a source file's pending OCR jobs. */
function withPendingOcr(sf: SourceFile, list: PendingOcr[]): void {
  if (list.length) sf.pendingOcr = list;
  else delete sf.pendingOcr;
}

/** Package-internal (OCR queue): changes a source's pending OCR jobs in one governed change. Nothing is written when unchanged. */
export async function updatePendingOcr(
  core: RepoCore,
  projectId: string,
  sourceId: string,
  edit: (list: PendingOcr[], sf: SourceFile) => PendingOcr[],
): Promise<SourceFile> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const current = await readSourceFile(core, st, sourceId);
  return runMutation(
    core,
    projectId,
    storeRequest(current.source.provenance),
    async (tx) => {
      const cur = await readSourceFile(core, st, sourceId);
      const before = cur.pendingOcr ?? [];
      const next = edit(structuredClone(before), cur);
      if (JSON.stringify(next) === JSON.stringify(before)) return cur;
      const sf: SourceFile = { ...cur, source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor } };
      withPendingOcr(sf, next);
      await writeSourceFile(core, tx, sf);
      tx.record("source", sourceId, cur.source, sf.source);
      return sf;
    },
    { op: "asset.ocr-pending", entity: { type: "source", id: sourceId } },
  );
}

/**
 * Package-internal (OCR queue, R106): edits the pending OCR jobs of several sources in ONE governed
 * change (each source's store request evaluated and audited about it). Unchanged sources are not written.
 */
export async function updatePendingOcrMany(
  core: RepoCore,
  projectId: string,
  sourceIds: string[],
  edit: (list: PendingOcr[], sf: SourceFile) => PendingOcr[],
): Promise<void> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const ids = [...new Set(sourceIds)];
  if (!ids.length) return;
  const current = await Promise.all(ids.map((id) => readSourceFile(core, st, id)));
  await runMutation(
    core,
    projectId,
    current.map((sf) => storeRequest(sf.source.provenance)),
    async (tx) => {
      for (const id of ids) {
        const cur = await readSourceFile(core, st, id);
        const before = cur.pendingOcr ?? [];
        const next = edit(structuredClone(before), cur);
        if (JSON.stringify(next) === JSON.stringify(before)) continue;
        const sf: SourceFile = { ...cur, source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor } };
        withPendingOcr(sf, next);
        await writeSourceFile(core, tx, sf);
        tx.record("source", id, cur.source, sf.source);
      }
    },
    { op: "asset.ocr-pending", entityFor: (i) => ({ type: "source", id: ids[i]! }) },
  );
}

/** Sets (or, when empty, removes) a source file's pending proxies. */
function withPending(sf: SourceFile, list: PendingProxy[]): void {
  if (list.length) sf.pendingProxies = list;
  else delete sf.pendingProxies;
}

/**
 * Package-internal (R83): changes a source's pending viewing proxies (e.g. marks one failed, or
 * drops one whose original is gone) in one governed change. Nothing is written when unchanged.
 */
export async function updatePendingProxies(
  core: RepoCore,
  projectId: string,
  sourceId: string,
  edit: (list: PendingProxy[], sf: SourceFile) => PendingProxy[],
): Promise<SourceFile> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const current = await readSourceFile(core, st, sourceId);
  return runMutation(
    core,
    projectId,
    storeRequest(current.source.provenance),
    async (tx) => {
      const cur = await readSourceFile(core, st, sourceId);
      const before = cur.pendingProxies ?? [];
      const next = edit(structuredClone(before), cur);
      if (JSON.stringify(next) === JSON.stringify(before)) return cur;
      const sf: SourceFile = { ...cur, source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor } };
      withPending(sf, next);
      await writeSourceFile(core, tx, sf);
      tx.record("source", sourceId, cur.source, sf.source);
      return sf;
    },
    { op: "asset.proxy-pending", entity: { type: "source", id: sourceId } },
  );
}

/**
 * Adds an original file to an existing source (originals are never replaced: a refreshed platform
 * snapshot is a new, dated original next to the first one). Named `<source> - <label>.<ext>` in
 * `original/`, governed and audited like any change to the source.
 */
export async function addOriginalAsset(
  core: RepoCore,
  projectId: string,
  sourceId: string,
  input: OriginalAssetInput,
  /** Package-internal: a newly captured file (e.g. a drop onto the source): its capture method is evaluated and audited in the same change. */
  internal: {
    captureMethod?: Provenance["captureMethod"];
    /** The platform the capture is from (protocol.platforms applies, R99 I8). */
    capturePlatform?: string;
    hasLocation?: boolean;
    /** FR-787: `hasLocation` only because the file's details could not be read. */
    locationUnread?: boolean;
    refuse?: RefuseHook;
    /** Viewing proxies to queue for the new original (R83), written to source.json in the same change. */
    pendingProxies?: (asset: Asset) => PendingProxy[];
  } = {},
): Promise<Asset> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const current = await readSourceFile(core, st, sourceId);
  const reqs: MutateRequest[] = [
    ...(internal.captureMethod ? [{ action: "capture" as const, capture: { method: internal.captureMethod, ...(internal.capturePlatform ? { platform: internal.capturePlatform } : {}) } }] : []),
    storeRequest(current.source.provenance, internal.hasLocation === true, internal.locationUnread === true),
  ];
  return runMutation(
    core,
    projectId,
    reqs,
    async (tx) => addOriginalInTx(core, tx, sourceId, input, internal.pendingProxies),
    { op: "asset.add-original", entity: { type: "source", id: sourceId }, ...(internal.refuse ? { refuse: internal.refuse } : {}) },
  );
}

/**
 * Inside a running change (Task F11: a held file the researcher accepted, attached in the change that resolves its
 * review entry): adds `input` as an original of the source, as `addOriginalAsset` does. The caller has evaluated the
 * capture method and `store` for the change.
 */
export async function addOriginalInTx(core: RepoCore, tx: Tx, sourceId: string, input: OriginalAssetInput, pendingProxies?: (asset: Asset) => PendingProxy[]): Promise<Asset> {
  const st = tx.state;
  let cur = await readSourceFile(core, st, sourceId);
  const folder = cur.source.folder;
  const folderName = folder.slice(folder.lastIndexOf("/") + 1);
  const sourceName = folderName.replace(/\s*\[[^\]]*\](?: \(\d+\))?\s*$/, "");
  const ext = input.ext.replace(/^\.+/, "").toLowerCase();
  let name = originalFileName(`${sourceName} - ${input.label}`, ext);
  if (tx.encrypted) name = encName(name);
  const dir = `${folder}/original`;
  await tx.mkdir(dir);
  const taken = await takenNames(core.root, dir, cur.assets);
  name = withCollisionSuffix(name, (n) => taken.has(foldName(n)));
  const rel = `${dir}/${name}`;
  if (input.fromEncrypted && !tx.encrypted) throw new TypeError("an encrypted input file needs an encrypted project");
  const { sha256, bytes } = await tx.copyFile(input.fromPath, rel, {
    encrypt: tx.encrypted,
    mode: fileMode(core, st, cur.source.provenance.identifiable),
    ...(input.fromEncrypted ? { sourceEncrypted: true } : {}),
    ...(input.noFollow ? { noFollow: true } : {}),
  });
  // Fault 26: the copy can take long, and a synced folder can bring a newer record meanwhile. The file is added to that one.
  cur = await readSourceFile(core, st, sourceId);
  // Nor may it take the name that record gives another file by then: two entries of the source would name one file.
  if (cur.source.folder !== folder || cur.assets.some((a) => foldName(a.path) === foldName(rel))) throw new InvalidInputError(CHANGED_MEANWHILE);
  const asset = Asset.parse({
    id: newId(),
    sourceId,
    role: "original",
    kind: input.kind,
    path: rel,
    encrypted: tx.encrypted,
    sha256,
    bytes,
    mime: input.mime ?? mimeFor(ext),
    ...(input.metadata ? { metadata: input.metadata } : {}),
    ...(input.acquired ? { acquired: input.acquired } : {}),
  });
  tx.entity("asset", asset.id);
  const sf: SourceFile = { ...cur, source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor }, assets: [...cur.assets, asset] };
  const more = pendingProxies?.(asset) ?? [];
  if (more.length) withPending(sf, [...(cur.pendingProxies ?? []), ...more]);
  const written = await writeSourceFile(core, tx, sf);
  tx.record("asset", asset.id, null, asset);
  tx.index((sink) => sink.indexSource(written));
  return asset;
}

/** What the platform gave of a post that the project has in part (`completePost`). */
export interface PostFiles {
  /** The post's files as the post shows them, the thumbnails after them; `one`: the post has one of this kind, so the one its source got from it before is the same in another form. */
  files: Array<{ path: string; kind: string; ext: string; encrypted?: boolean; metadata?: Asset["metadata"]; one?: boolean }>;
  /** The post's details of today, a new dated original. */
  details: OriginalAssetInput;
  hasLocation: boolean;
  /** The platform gave every file of the post. */
  whole: boolean;
  /** Also keep the details when no file is new and the post did not come whole. */
  keepDetails: boolean;
}

/** The SHA-256 of a file's own bytes, also of one that is in the project's encrypted format: what an asset's `sha256` is. */
async function ownSha256(tx: Tx, path: string, encrypted: boolean): Promise<string> {
  const hash = createHash("sha256");
  const add = async (chunks: AsyncIterable<Uint8Array>) => {
    for await (const chunk of chunks) hash.update(chunk);
  };
  if (!encrypted) await pipeline(createReadStream(path), add);
  else {
    const { key, keyId } = tx.key();
    await pipeline(createReadStream(path), decryptStream((id) => (id === keyId ? key : undefined)), add);
  }
  return hash.digest("hex");
}

/**
 * The originals that came from the post itself: those its source was made with, which the provenance names, and those that
 * `completePost` added, which say when they were captured. A file that a person put on the source is not one of them,
 * whatever its kind: it stands in for nothing of the post.
 */
export function originalsOfPost(sf: SourceFile): Asset[] {
  return sf.assets.filter((a) => a.role === "original" && (Object.hasOwn(sf.source.provenance.fileHashes, a.id) || a.metadata?.capturedAt !== undefined));
}

/**
 * FR-1072: adds to a post's source the files it does not hold, each in its place among those it holds, and the details of
 * today: ONE governed, audited change, which reads the source itself, so what a person did meanwhile stays, and the same
 * post asked for twice gives one set of files. The files that are there, and everything else of the source, are not touched.
 *
 * A file is known by its SHA-256, a destroyed one by the hash its record keeps: neither is stored again. Any other is stored:
 * where the platform gives a file in other bytes than before, it is there twice rather than that one is missing. But:
 * - when the source has a destroyed file of the post that is not among those that came, one of the new files may be that
 *   one. None of the kind is stored then, and `unsure` says that the post is still in part;
 * - of a post that does not come whole, a new file is left out when the source holds files of its kind that earlier
 *   completions added and that did not come this time, at least as many as came now: else a post one of whose files comes in other bytes each time would
 *   grow with each run, whether or not its other files are known (FR-1194). The price: such a file may truly be new. The
 *   source then keeps its mark, and the file is stored when the post comes whole; if the post is deleted before that, it
 *   is missing.
 */
export async function completePost(core: RepoCore, projectId: string, sourceId: string, post: PostFiles): Promise<{ added: Asset[]; unsure: boolean }> {
  core.assertWritable();
  const st = core.state(projectId);
  core.assertUnlocked(st);
  const current = await readSourceFile(core, st, sourceId);
  const made: Asset[] = [];
  return runMutation(
    core,
    projectId,
    storeRequest(current.source.provenance, post.hasLocation),
    async (tx) => {
      const before = await readSourceFile(core, st, sourceId);
      const originals = before.assets.filter((a) => a.role === "original");
      const ofPost = originalsOfPost(before);
      const came: Array<PostFiles["files"][number] & { sha256: string; asset?: string }> = [];
      for (const f of post.files) {
        const sha256 = await ownSha256(tx, f.path, f.encrypted === true);
        const held = originals.find((a) => a.sha256 === sha256) ?? (f.one ? ofPost.find((a) => a.kind === f.kind) : undefined);
        came.push({ ...f, sha256, ...(held ? { asset: held.id } : {}) });
      }
      let unsure = false;
      const wanted = came.filter((f, i) => {
        if (f.asset || came.findIndex((x) => x.sha256 === f.sha256) < i) return false;
        const held = ofPost.filter((a) => a.kind === f.kind);
        const unknown = held.filter((a) => !came.some((x) => x.asset === a.id));
        if (unknown.some((a) => a.status === "destroyed")) {
          unsure = true;
          return false;
        }
        const addedSince = unknown.filter((a) => !Object.hasOwn(before.source.provenance.fileHashes, a.id));
        return post.whole || addedSince.length < came.filter((x) => x.kind === f.kind).length;
      });
      if (!wanted.length && !post.keepDetails && (!post.whole || unsure)) return { added: [], unsure };

      const folder = before.source.folder;
      const folderName = folder.slice(folder.lastIndexOf("/") + 1);
      const dir = `${folder}/original`;
      await tx.mkdir(dir);
      const taken = await takenNames(core.root, dir, before.assets);
      const copy = async (from: string, name: string, ext: string, kind: string, encrypted: boolean, metadata: Asset["metadata"]): Promise<Asset> => {
        if (encrypted && !tx.encrypted) throw new TypeError("an encrypted input file needs an encrypted project");
        let file = originalFileName(name, ext);
        if (tx.encrypted) file = encName(file);
        file = withCollisionSuffix(file, (n) => taken.has(foldName(n)));
        taken.add(foldName(file));
        const path = `${dir}/${file}`;
        const { sha256, bytes } = await tx.copyFile(from, path, { encrypt: tx.encrypted, mode: fileMode(core, st, before.source.provenance.identifiable), ...(encrypted ? { sourceEncrypted: true } : {}) });
        const asset = Asset.parse({ id: newId(), sourceId, role: "original", kind, path, encrypted: tx.encrypted, sha256, bytes, mime: mimeFor(ext), ...(metadata ? { metadata } : {}) });
        made.push(asset);
        return asset;
      };
      const added: Asset[] = [];
      for (const f of wanted) {
        const asset = await copy(f.path, folderName.replace(/ \(\d+\)$/, ""), f.ext, f.kind, f.encrypted === true, { ...f.metadata, capturedAt: tx.at }); // how `originalsOfPost` knows it
        f.asset = asset.id;
        added.push(asset);
      }
      const { details } = post;
      const sourceName = folderName.replace(/\s*\[[^\]]*\](?: \(\d+\))?\s*$/, "");
      const dated = await copy(details.fromPath, `${sourceName} - ${details.label}`, details.ext, details.kind, details.fromEncrypted === true, details.metadata);

      // Fault 26, as in `addOriginalInTx`: a synced folder can bring a newer record while the files are copied.
      const cur = await readSourceFile(core, st, sourceId);
      if (cur.source.folder !== folder || cur.assets.some((a) => made.some((m) => foldName(a.path) === foldName(m.path) || (m !== dated && a.role === "original" && a.sha256 === m.sha256)))) {
        throw new InvalidInputError(CHANGED_MEANWHILE);
      }
      const assets = [...cur.assets];
      for (const asset of added) {
        // After the file that stands before it in the post, else before the next one that is there.
        const at = came.findIndex((f) => f.asset === asset.id);
        const placeOf = (f: { asset?: string }) => assets.findIndex((a) => a.id === f.asset);
        const earlier = came.slice(0, at).map(placeOf).filter((i) => i >= 0).at(-1);
        const later = came.slice(at + 1).map(placeOf).find((i) => i >= 0);
        assets.splice(earlier !== undefined ? earlier + 1 : (later ?? 0), 0, asset);
      }
      assets.push(dated);
      const sf: SourceFile = { ...cur, source: { ...cur.source, modifiedAt: tx.at, modifiedBy: tx.actor }, assets };
      const written = await writeSourceFile(core, tx, sf);
      tx.entity("asset", made[0]!.id);
      for (const a of made) tx.record("asset", a.id, null, a);
      tx.index((sink) => sink.indexSource(written));
      return { added, unsure };
    },
    {
      op: "asset.add-original",
      entity: { type: "source", id: sourceId },
      auditDetails: () => (made.length > 1 ? { files: made.map((a) => ({ asset: a.id, ext: a.path.replace(/\.enc$/, "").split(".").at(-1) })) } : {}),
    },
  );
}
