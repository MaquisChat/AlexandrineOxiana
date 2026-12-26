/**
 * One-click project export in open formats (spec 9, R90 c): a new folder in `dest` (which must be
 * outside the library), `<project> - export - modified <YYYY-MM-DD HHmm>/`, holding
 *
 *   sources.csl.json   CSL-JSON of the exported sources (refman-export's writer)
 *   sources.bib        BibTeX of the same (read back exactly by bibtexAdapter)
 *   notes.txt          what was left out and why (only when something was)
 *   Sources/<source folder name>/
 *     source.json      the source as stored (metadata, provenance, annotations …), decrypted; a file linked in
 *                      place is recorded without where it is on the computer (R379, FR-A14): no `linked` paths,
 *                      `linkedInPlace: true`, and `path` its place in this export (`files/<name>`), or its
 *                      name alone when it is not in the export (see notes.txt)
 *     <name>.md        Markdown: metadata, annotations, notes — all user text escaped
 *     files/           the original files, decrypted
 *     files/derived/   derived text (transcripts, OCR, translations), decrypted, listed in the Markdown
 *
 * Governance: each source is evaluated with `evaluate({action:'export', export:{identifiable,
 * hasLocation}})` (hasLocation: it has photos, videos or audio); a deny refuses the whole export
 * (audited, PolicyDeniedError). Under `deidentified-only`, identifiable sources are left out
 * entirely. Files are decrypted only after that decision. Located media follow the decision's
 * location rule (`sharing.locationMetadata`): keep → the original; coarsen / strip → the source's
 * verified viewing proxy for it (its recorded rule at least as strict), else the original only if
 * its metadata, read again, shows no location; otherwise the file is left out with a note. A post's
 * details (their files, and the copy in source.json) go out without the place of the post under
 * coarsen and strip alike, however they were stored (FR-1034); a details file that cannot be read as
 * such is left out, with the same note as a photo whose details cannot be read.
 * Destroyed files (retention) are not there to export; notes.txt states a destruction as fact only
 * while the project's log verifies and no restore named the file as left out on records the app
 * could not vouch for (FR-410). The folder is written as
 * `<folder>.partial` and renamed when complete; leftover .partial folders (a crash) are overwritten
 * and removed by the next export. `dest` is checked where it really is (the realpath of its nearest
 * existing ancestor), before and after it is created. File and folder names are pseudonymized
 * with the project's pseudonym map when its governance requires it (names in the library already
 * are; this also covers codes assigned since). Everything is written 0600 (folders 0700).
 *
 * Audit (FR-966): `export.project-started` before the `.partial` folder is made, because readable copies are in it for as
 * long as the copying takes, and `export.project` in the one write turn that gives the folder its final name. Both hold
 * counts and one random `saveId`; never a path, a name, a title or a source's id. Without "started" nothing is copied.
 * "Started" alone means that the export was attempted and its files may or may not be there; it is never taken back. A
 * folder that has its final name is never removed: a close, or a library gone offline, refuses the turn before the
 * rename, and only the `.partial` folder goes. When only `export.project` cannot be written, the folder is whole and
 * stays, and the export succeeds: the last of the notes it returns says so (PROJECT_EXPORT_UNFINISHED_NOTE). No exported
 * file holds that note: notes.txt was written before the folder got its name.
 */
import { randomUUID } from "node:crypto";
import * as fsp from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  formatModified,
  primary,
  pseudonymize,
  sanitizeSegment,
  withCollisionSuffix,
  type Anchor,
  type Annotation,
  type Asset,
  type AuditEvent,
  type Creator,
  type SourceFile,
} from "@ao/core";
import { hasPlace, withoutPlace } from "../capture/snapshot.js";
import { decryptStream } from "../crypto/format.js";
import { extractMetadata } from "../extract/index.js";
import { copyFileAtomic, renameWithRetry, writeFileAtomic } from "../fs/atomic.js";
import { shredPath, type FileId } from "../fs/shred.js";
import { LOCATED_MEDIA, locationUnread, mayHaveLocation } from "../import/resolve.js";
import { stricterLocation, type LocationMode } from "../repo/assets.js";
import { LibraryClosedError, PolicyDeniedError, isLockedRefusal } from "../repo/errors.js";
import { isClosed } from "../library.js";
import { exportClosedSentence } from "@ao/shared";
import { decryptBytes, foldName, makeInside, namesIn } from "../repo/io.js";
import {
  appendLibraryEvent,
  authorizeProcessing,
  currentProjectLocationMode,
  lookupPolicyInfo,
  newSaveId,
  projectDataKey,
  projectPseudonymMap,
  publishRecorded,
  repoProjectInfo,
  pseudonymizesIdentifiable,
  repoLibrary,
  verifiedAuditEvents,
  type Repo,
} from "../repo/repo.js";
import { activeTemp } from "../tmp-registry.js";
import { WITHHELD_NOTE } from "./bibliography.js";
import { PARTICIPANT_CODE_MISSING_NOTE, PARTICIPANT_NO_LIST_NOTE, PARTICIPANT_NO_NAMES_NOTE, buildExport } from "./refman-export.js";

/** The export destination is inside the library (or not a folder). */
export class ExportDestinationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportDestinationError";
  }
}

/** FR-966 (the owner's words, word for word): the folder is whole, and only its "finished" audit entry could not be written. */
export const PROJECT_EXPORT_UNFINISHED_NOTE = "The project was exported, but the audit log shows only that the export was started.";

export interface ProjectExportResult {
  /** The export folder. */
  path: string;
  exported: number;
  withheld: number;
  /** Files left out (location rule, destroyed). */
  omittedFiles: number;
  /** What the person is told about this export: also in notes.txt, except PROJECT_EXPORT_UNFINISHED_NOTE. */
  notes: string[];
}

/** Derived text worth exporting: transcripts, OCR, translations, notes (not proxies, thumbnails or media). */
function isDerivedText(a: Asset): boolean {
  if (a.kind === "proxy" || a.kind === "thumbnail") return false;
  const m = a.mime.toLowerCase();
  return m.startsWith("text/") || /\.(?:txt|vtt|srt|md|json)(?:\.enc)?$/iu.test(a.path);
}

/**
 * The source record as exported (R379, FR-A14): a file linked in place loses its `linked` paths (its absolute path, and
 * a library-relative one that may climb out with ".."), is marked `linkedInPlace`, and its `path` becomes its place in
 * this export, or its (exported) name alone when it is not in it. Where the project hides places, the post's details in
 * it are without the place of the post (FR-1034). The library's own record is not changed.
 */
function exportedRecord(stored: SourceFile, mode: LocationMode, exportedAs: ReadonlyMap<string, string>, nameOf: (n: string) => string): unknown {
  const { provenance } = stored.source;
  const sf =
    mode !== "keep" && hasPlace(provenance.platformSnapshot)
      ? { ...stored, source: { ...stored.source, provenance: { ...provenance, platformSnapshot: withoutPlace(provenance.platformSnapshot) } } }
      : stored;
  if (!sf.assets.some((a) => a.linked)) return sf;
  return {
    ...sf,
    assets: sf.assets.map((a) => {
      if (!a.linked) return a;
      const { linked: _linked, ...rest } = a;
      return { ...rest, path: exportedAs.get(a.id) ?? nameOf(a.path.slice(a.path.lastIndexOf("/") + 1)), linkedInPlace: true };
    }),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * What the project's records say of a destroyed file, for the export's notes (FR-410, R365 a; the
 * sentences are R473's, each no more than its evidence gives):
 *   own — the project's own verified log records its destruction by the file's own id, or by its moment in an
 *     entry recorded since the copy's last restore;
 *   ownOrSameContent — in a restored copy, its moment is that of a destruction the log recorded before a restore
 *     (FR-724): the file was destroyed in the project the copy was restored from, or it was left out at that restore
 *     for having the bytes of a file destroyed then (the log keeps the earlier project's ids, and the two records are
 *     alike), so the sentence says it is one or the other;
 *   restoredVerified — a restore left it out on a verified record in this library (possibly another project's);
 *   restoredUnverified — a restore left it out on records the app could not verify;
 *   anchorMissing — the log itself holds together, but this computer's record of where it ends (its anchor kept
 *     outside the library) is missing or unreadable now, or this computer recorded it so (`audit.anchor-missing`)
 *     after the copy's latest restore, so nothing is stated as fact (FR-732 1, R507 b);
 *   anchorMissingElsewhere — the same, recorded only by another computer, or before the latest restore (in the
 *     project the copy was restored from): the note says when, and claims nothing of this computer (R507 b);
 *   logNotIntact — the project's own audit log is not whole (`Repo.verifyAudit`: its chain, its end against the
 *     anchor, no alteration of the log recorded at an earlier opening), so nothing is stated as fact.
 * Both of the last two stand for good once an earlier opening recorded the finding: the log is never rewritten, so
 * the entry that records it stays, and what was written before it cannot be vouched for again (R82).
 */
type DestroyedBasis = "own" | "ownOrSameContent" | "restoredVerified" | "restoredUnverified" | "anchorMissing" | "anchorMissingElsewhere" | "logNotIntact";
const DESTROYED_BASES: DestroyedBasis[] = ["own", "ownOrSameContent", "restoredVerified", "restoredUnverified", "anchorMissing", "anchorMissingElsewhere", "logNotIntact"];
/** `on`: for `anchorMissingElsewhere`, the dates of the recorded losses ("2026-12-02", or "2026-12-02 and 2026-12-05"). */
const DESTROYED_NOTE: Record<DestroyedBasis, (n: number, on: string) => string> = {
  own: (n) => `${plural(n, "file was", "files were")} destroyed under the project's retention rule and ${n === 1 ? "is" : "are"} not included.`,
  ownOrSameContent: (n) =>
    n === 1
      ? "1 file is not included. A verified record in this library shows that it, or another file with the same content, was destroyed under a retention rule."
      : `${n} files are not included. Verified records in this library show that they, or other files with the same content, were destroyed under a retention rule.`,
  restoredVerified: (n) =>
    n === 1
      ? "1 file is not included. It was left out when this project was restored from a backup, because a verified record in this library shows it was destroyed."
      : `${n} files are not included. They were left out when this project was restored from a backup, because verified records in this library show they were destroyed.`,
  restoredUnverified: (n) =>
    n === 1
      ? "1 file is not included. It was left out when this project was restored from a backup, because records the app could not verify name it as destroyed."
      : `${n} files are not included. They were left out when this project was restored from a backup, because records the app could not verify name them as destroyed.`,
  anchorMissing: (n) =>
    n === 1
      ? "1 file is not included. It is marked as destroyed, but this computer's record of where the project's audit log ends was missing or could not be read, so the app cannot confirm that the log is complete or that the file was destroyed."
      : `${n} files are not included. They are marked as destroyed, but this computer's record of where the project's audit log ends was missing or could not be read, so the app cannot confirm that the log is complete or that they were destroyed.`,
  anchorMissingElsewhere: (n, on) =>
    n === 1
      ? `1 file is not included. It is marked as destroyed, but on ${on} a computer that kept this project's audit log found its record of where the log ends missing or unreadable, so the app cannot confirm that the log is complete or that the file was destroyed.`
      : `${n} files are not included. They are marked as destroyed, but on ${on} a computer that kept this project's audit log found its record of where the log ends missing or unreadable, so the app cannot confirm that the log is complete or that they were destroyed.`,
  logNotIntact: (n) =>
    n === 1
      ? "1 file is not included. It is marked as destroyed, but the project's audit log does not hold together, so the app cannot confirm it."
      : `${n} files are not included. They are marked as destroyed, but the project's audit log does not hold together, so the app cannot confirm it.`,
};

/**
 * From the project's verified audit log: what each destroyed file rests on. A destruction the log
 * records is the change's `delete` event (op `retention.destroy`) naming the file's id, or, for a
 * file destroyed in the project a copy was restored from before its backup was made (the log keeps
 * that project's ids), the same moment (`destroyedAt` is that change's time) — also for an entry of
 * the earlier form, which lists no files (R484 j). A match by a moment recorded before a restore cannot
 * tell such a file from one that restore left out because a file with its bytes was destroyed at that
 * moment (FR-724; or, by a coincidence of moments, because another project destroyed the same bytes):
 * it gets the sentence that says it is one or the other. A file a restore
 * named as left out on unverified records keeps that mark. Any other destroyed file of a restored
 * copy was left out by a restore: on a verified record, unless a restore made before the files were
 * named (a count of unverified ones, no list; R473 M1) may have left it out. Such an entry holds only
 * its counts and its time, so the files it may have left out are told by time (R484 k): a restore
 * leaves a file out only on a destruction recorded before it, and the file's `destroyedAt` is that
 * destruction's time; so a file whose `destroyedAt` is at or before the latest such entry's time (or
 * that has none) may be one of them and gets the unverified sentence. A file whose `destroyedAt` is
 * later may still be one of them, on unverified records that claim a later time (FR-732 3): it keeps
 * the verified sentence only where a later restore that left files out on a verified record was made
 * at or after that time, and so could have left it out; otherwise it gets the unverified one. (A later
 * restore's verified files are not named by it, so one of them destroyed at or before the earlier
 * entry's time still gets the unverified sentence: never stated as fact.)
 *
 * FR-743 (R505 d): a restore now also names the files it left out on a verified record (`destroyedVerifiedAssetIds`, ids
 * only, an empty list too). A file so named gets the verified sentence. The window of FR-732 (3) is then closed: only a
 * later restore that left files out on a verified record WITHOUT naming them (an older entry) can stand for a file of a
 * count-only restore; one that names them does not. And where every restore in the log names its files both ways, a
 * file matched only by the moment of a destruction recorded before a restore was named by none of them, so it was
 * destroyed before the backup under the project's own rule (in the project the copy was restored from): it gets the
 * own-rule sentence. Entries of the older forms keep today's sentences exactly.
 */
function destroyedBasis(events: AuditEvent[]): (a: Asset) => DestroyedBasis {
  const namedUnverified = new Set<string>();
  const recordedIds = new Set<string>();
  /** Moments of destructions recorded since the last restore entry, and before one. */
  let recordedSince = new Set<string>();
  const recordedBeforeRestore = new Set<string>();
  let restored = false;
  /** The latest time of a restore entry that counted files left out on unverified records without naming them. */
  let countOnlyUntil = Number.NEGATIVE_INFINITY;
  /**
   * The latest time of a restore entry that names its unverified files and left files out on a verified record without
   * naming those (FR-743: an entry that names them stands only for the files it names).
   */
  let verifiedLeftOutUntil = Number.NEGATIVE_INFINITY;
  /** FR-743: the files restores named as left out on a verified record. */
  const namedVerified = new Set<string>();
  /** FR-743: every restore entry in the log names the files it left out, on unverified and on verified records alike. */
  let everyRestoreNamed = true;
  for (const e of events) {
    const d = (e.details ?? {}) as {
      op?: unknown;
      destroyedAssets?: unknown;
      destroyedUnverifiedAssetIds?: unknown;
      destroyedVerifiedAssetIds?: unknown;
      leftOutUnverified?: unknown;
      leftOutDestroyed?: unknown;
    };
    if (e.action === "delete" && d.op === "retention.destroy") {
      if (Array.isArray(d.destroyedAssets)) for (const id of d.destroyedAssets) if (typeof id === "string") recordedIds.add(id);
      // Its moment counts whatever the entry's form: one of the earlier form names no files (R484 j).
      recordedSince.add(e.at);
    }
    if (e.action !== "project.restored") continue;
    restored = true;
    for (const t of recordedSince) recordedBeforeRestore.add(t);
    recordedSince = new Set();
    const t = Date.parse(e.at);
    const verifiedNamed = Array.isArray(d.destroyedVerifiedAssetIds);
    if (verifiedNamed) {
      for (const id of d.destroyedVerifiedAssetIds as unknown[]) if (typeof id === "string") namedVerified.add(id);
    } else everyRestoreNamed = false;
    if (Array.isArray(d.destroyedUnverifiedAssetIds)) {
      for (const id of d.destroyedUnverifiedAssetIds) if (typeof id === "string") namedUnverified.add(id);
    } else if (typeof d.leftOutUnverified === "number" && d.leftOutUnverified > 0) {
      everyRestoreNamed = false;
      countOnlyUntil = Math.max(countOnlyUntil, Number.isNaN(t) ? Number.POSITIVE_INFINITY : t);
      continue;
    }
    if (!verifiedNamed && typeof d.leftOutDestroyed === "number" && d.leftOutDestroyed > 0 && !Number.isNaN(t)) verifiedLeftOutUntil = Math.max(verifiedLeftOutUntil, t);
  }
  return (a) => {
    if (namedUnverified.has(a.id)) return "restoredUnverified";
    if (recordedIds.has(a.id)) return "own";
    if (namedVerified.has(a.id)) return "restoredVerified";
    if (a.destroyedAt !== undefined && recordedBeforeRestore.has(a.destroyedAt)) return everyRestoreNamed ? "own" : "ownOrSameContent";
    if (a.destroyedAt !== undefined && recordedSince.has(a.destroyedAt)) return "own";
    if (!restored) return "own";
    if (countOnlyUntil === Number.NEGATIVE_INFINITY) return "restoredVerified";
    const t = a.destroyedAt === undefined ? Number.NaN : Date.parse(a.destroyedAt);
    return Number.isNaN(t) || t <= countOnlyUntil || t > verifiedLeftOutUntil ? "restoredUnverified" : "restoredVerified";
  };
}

// ------------------------------------------------------------------------------------------
// Markdown

/** User text for Markdown: HTML special characters as entities, Markdown punctuation escaped. */
export function escapeMarkdown(s: string): string {
  return s
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/[\\`*_{}[\]()#+!|~]/gu, (c) => `\\${c}`)
    .replace(/^(\s*)([-=])/gmu, "$1\\$2")
    .replace(/^(\s*\d+)\./gmu, "$1\\.");
}

/** A paragraph of user text: each line escaped, line breaks kept. */
const para = (s: string) =>
  s
    .split(/\r?\n/u)
    .map((l) => escapeMarkdown(l))
    .join("  \n");
const quote = (s: string) =>
  s
    .split(/\r?\n/u)
    .map((l) => `> ${escapeMarkdown(l)}`)
    .join("\n");

function creatorText(c: Creator): string {
  const name = c.family ? [c.given, c.family].filter(Boolean).join(" ") : (c.literal ?? c.given ?? c.handle ?? "");
  return `${name} (${c.role})`;
}

const mmss = (ms: number) => {
  const t = Math.floor(ms / 1000);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

function where(a: Anchor, pageLabel?: string): string {
  switch (a.kind) {
    case "pdf":
      return `page ${pageLabel ?? a.page}`;
    case "time-range":
      return `${mmss(a.startMs)}–${mmss(a.endMs)}`;
    case "text-range":
      return `characters ${a.start}–${a.end}`;
    case "epub-cfi":
      return "EPUB location";
    case "image-region":
      return a.page ? `image region, page ${a.page}` : "image region";
    case "transcript-segment":
      return plural(a.segmentIds.length, "transcript segment", "transcript segments");
  }
}

const KIND_LABEL: Record<Annotation["kind"], string> = {
  highlight: "Highlight", underline: "Underline", note: "Note", image: "Image", ink: "Drawing", "coded-segment": "Coded segment", clip: "Clip", screenshot: "Screenshot",
};

function markdownOf(sf: SourceFile, files: string[], derived: Array<{ file: string; kind: string; lang?: string }>): string {
  const s = sf.source;
  const out: string[] = [`# ${escapeMarkdown(primary(s.title) || "(untitled)")}`, ""];
  const field = (label: string, v: string | undefined) => {
    if (v && v.trim()) out.push(`- **${escapeMarkdown(label)}:** ${escapeMarkdown(v.trim())}`);
  };
  field("Type", s.type);
  field("Creators", s.creators.map(creatorText).join("; "));
  field("Issued", s.issued);
  field("Container", s.container ? primary(s.container) : undefined);
  field("Publisher", s.publisher);
  field("Volume", s.volume);
  field("Issue", s.issue);
  field("Pages", s.page);
  field("DOI", s.identifiers.doi);
  field("ISBN", s.identifiers.isbn?.join(", "));
  field("URL", s.identifiers.url);
  field("Citation key", s.citationKey);
  for (const v of s.title.variants.slice(1)) field(`Title (${v.kind}, ${v.lang})`, v.value);
  for (const [k, v] of Object.entries(s.caseAttributes)) field(k, v);
  if (files.length) {
    out.push("", "## Files", "");
    for (const f of files) out.push(`- ${escapeMarkdown(f)}`);
  }
  if (derived.length) {
    out.push("", "## Derived text", "");
    for (const d of derived) out.push(`- ${escapeMarkdown(`derived/${d.file} (${d.kind}${d.lang ? `, ${d.lang}` : ""})`)}`);
  }
  const notes = sf.annotations.filter((a) => a.kind === "note" && a.anchors.length === 0);
  const anns = sf.annotations.filter((a) => !notes.includes(a));
  if (anns.length) {
    out.push("", "## Annotations");
    for (const a of anns) {
      const at = a.anchors[0] ? ` — ${where(a.anchors[0], a.pageLabel)}` : "";
      out.push("", `### ${KIND_LABEL[a.kind]}${escapeMarkdown(at)}`, "");
      if (a.quote) out.push(quote(a.quote), "");
      if (a.body) out.push(para(a.body), "");
      out.push(`*${byline(a)}*`);
    }
  }
  if (notes.length) {
    out.push("", "## Notes");
    for (const n of notes) {
      out.push("", para(n.body ?? ""), "", `*${byline(n)}*`);
    }
  }
  return `${out.join("\n")}\n`;
}

/** An annotation's author and time; an imported one its source gave no author for has none (D22): its time alone. */
function byline(a: { author?: string; createdAt: string }): string {
  return a.author ? `${escapeMarkdown(a.author)}, ${escapeMarkdown(a.createdAt)}` : escapeMarkdown(a.createdAt);
}

// ------------------------------------------------------------------------------------------

/**
 * Where `p` really is (R92 I1): the realpath of its nearest existing ancestor, with the rest of the
 * path after it — so a folder that does not exist yet, under a symbolic link into the library, is
 * seen where it would be created.
 */
async function realOrResolved(p: string): Promise<string> {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(await fsp.realpath(cur), ...rest);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(p);
      rest.unshift(basename(cur));
      cur = parent;
    }
  }
}

/** An export folder still being written (or left by a crash), possibly holding decrypted files. */
const PARTIAL = /^.+ - export - modified \d{4}-\d{2}-\d{2} \d{4}(?: \(\d+\))?\.partial$/u;
/** .partial folders being written by exports in this process (never swept). */
const activePartials = new Set<string>();
const STALE_PARTIAL_MS = 3600_000;

/** An export failed for a reason that is not one of the plain refusals above; the message names no path (R94). */
export class ExportFailedError extends Error {
  constructor(readonly code?: string) {
    super(`The export could not be completed${code ? ` (${code})` : ""}`);
    this.name = "ExportFailedError";
  }
}

/**
 * R551 M6: the library was closed (or went offline) while the export read it: a read through the closed library is
 * refused, so the export would not be true. Nothing is left in the destination, nothing is recorded as a failure.
 */
export class ExportCancelledError extends Error {
  override name = "ExportCancelledError";
  constructor(projectName: string) {
    super(exportClosedSentence(projectName));
  }
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);

/**
 * Exports the project in open formats into a new folder in `dest` (outside the library). Errors
 * other than the plain refusals (destination, governance) and "locked" become ExportFailedError, whose message
 * names no path (R94). An export a lock cuts short is "locked" (R386 a), never a failure or a damaged file.
 */
export async function exportProjectOpenFormats(repo: Repo, projectId: string, dest: string): Promise<ProjectExportResult> {
  try {
    return await exportInner(repo, projectId, dest);
  } catch (err) {
    // R551 M6: cut by the library's close: cancelled, in its own sentence (never "could not be completed").
    if (err instanceof LibraryClosedError) throw new ExportCancelledError(repo.getProject(projectId).name);
    if (err instanceof ExportDestinationError || err instanceof PolicyDeniedError || err instanceof ExportFailedError) throw err;
    // Only a lock is "locked" (R435 d): a file sealed under another key id is damage, an ExportFailedError.
    if (isLockedRefusal(err)) throw err;
    const code = (err as NodeJS.ErrnoException)?.code;
    throw new ExportFailedError(typeof code === "string" && /^[A-Z_]{2,32}$/u.test(code) ? code : undefined);
  }
}

async function exportInner(repo: Repo, projectId: string, dest: string): Promise<ProjectExportResult> {
  const lib = repoLibrary(repo);
  if (isClosed(lib)) throw new LibraryClosedError(); // R551 M6: nothing read from, or written into, a closed library
  const libReal = await realOrResolved(lib.root);
  const refuseInside = async () => {
    if (inside(await realOrResolved(dest), libReal) || inside(resolve(dest), resolve(lib.root))) {
      throw new ExportDestinationError("Choose a folder outside the library for the export");
    }
  };
  await refuseInside();
  const project = repo.getProject(projectId);
  const { clock, tz } = await lookupPolicyInfo(repo, projectId);
  // The engine's own condition decides whether names are pseudonymized (R92).
  const pseudonymizeNames = await pseudonymizesIdentifiable(repo, projectId);
  const map = pseudonymizeNames ? await projectPseudonymMap(repo, projectId) : new Map<string, string>();
  const nameOf = (n: string) => {
    let out = n.replace(/\.enc$/u, "");
    if (map.size) {
      try {
        out = pseudonymize(out, map);
      } catch {
        out = "file"; // fail closed: never a name that may hold a person's handle
      }
    }
    return sanitizeSegment(out);
  };

  const projectLocation = await currentProjectLocationMode(repo, projectId);
  // 1. Decisions (nothing is decrypted before them).
  const allowed: Array<{ sf: SourceFile; mode: LocationMode }> = [];
  let withheld = 0;
  for (const id of repo.listSourceIds(projectId)) {
    const sf = await repo.getSource(projectId, id);
    const hasLocation = sf.assets.some((a) => a.role === "original" && a.status !== "destroyed" && LOCATED_MEDIA.test(a.mime));
    const d = await authorizeProcessing(
      repo,
      projectId,
      { action: "export", export: { identifiable: sf.source.provenance.identifiable, hasLocation } },
      { op: "export.project", entity: { type: "source", id } },
    );
    const conditions = d.result === "allow_with_conditions" ? d.conditions : [];
    if (conditions.some((c) => c.type === "deidentified-only")) {
      withheld++;
      continue;
    }
    const loc = conditions.find((c) => c.type === "location");
    allowed.push({ sf, mode: loc && loc.type === "location" ? loc.mode : "keep" });
  }

  /** Destroyed files by what the project's records say of them (FR-410, R365 a, R473 I2/M1/M5). */
  const omitted: Record<DestroyedBasis, number> = { own: 0, ownOrSameContent: 0, restoredVerified: 0, restoredUnverified: 0, anchorMissing: 0, anchorMissingElsewhere: 0, logNotIntact: 0 };
  /** The dates of the recorded losses an `anchorMissingElsewhere` note gives. */
  let lossDates = "";
  /** Read only when there is a destroyed original; before the export folder is made, so a read that fails leaves none (R473 M2). */
  let basisOf: (a: Asset) => DestroyedBasis = () => "own";
  if (allowed.some(({ sf }) => sf.assets.some((a) => a.role === "original" && a.status === "destroyed"))) {
    // The log counts as intact only where `verifyAudit` finds it whole (R484 i): besides a chain that
    // verifies to the head this process holds (`verifiedAuditEvents`), it ends where the anchor kept
    // outside the library says and no earlier opening recorded it altered — a log cut at its end
    // verifies again from the reopen's head, and would otherwise lose the restore's entry unnoticed.
    const log = await verifiedAuditEvents(repo, projectId);
    const check = log.ok ? await repo.verifyAudit(projectId) : undefined;
    // What is wrong is said of what it is (FR-732 1): the log itself, or only this computer's record of where it
    // ends (missing or unreadable now, or recorded as missing at an earlier opening, with the log otherwise whole).
    const anchorOnly =
      log.ok &&
      check !== undefined &&
      (check.problem === undefined || check.problem.kind === "anchor-missing" || check.problem.kind === "anchors-unreadable") &&
      !log.events.some((e) => e.action === "audit.anchor-mismatch");
    let anchorBasis: DestroyedBasis = "anchorMissing";
    if (log.ok && anchorOnly && check?.problem === undefined) {
      // Only recorded losses (R507 b): "this computer's" only for one this computer recorded after the latest restore;
      // otherwise the dates the entries give, and nothing of this computer. Both kinds: the one true note of this
      // computer, which covers the same files (never two notes for them).
      const device = repoProjectInfo(repo, projectId).device;
      const lastRestore = log.events.reduce((at, e, i) => (e.action === "project.restored" ? i : at), -1);
      const losses = log.events.map((e, i) => ({ e, i })).filter(({ e }) => e.action === "audit.anchor-missing");
      if (!losses.some(({ e, i }) => e.device === device && i > lastRestore)) {
        anchorBasis = "anchorMissingElsewhere";
        const dates = [...new Set(losses.map(({ e }) => formatModified(new Date(e.at), tz).slice(0, 10)))].sort();
        lossDates = dates.length > 1 ? `${dates.slice(0, -1).join(", ")} and ${dates.at(-1)}` : (dates[0] ?? "");
      }
    }
    basisOf = log.ok && check?.ok ? destroyedBasis(log.events) : anchorOnly ? () => anchorBasis : () => "logNotIntact";
  }

  // 2. The export folder (new; never an existing one), written as "<folder>.partial" and renamed
  // at the end: a crash leaves decrypted files only in a .partial folder, removed next time (R92 I1).
  await makeInside(lib.root, dest);
  await refuseInside(); // again, now that it exists (a link could have appeared meanwhile)
  // Leftovers of this project's crashed exports (R94): only an hour old or more, and never one
  // another export in this process is still writing.
  // FR-638: a leading dot would hide the folder in the Finder, so it is prefixed, as a project's folder is.
  const earlierStem = `${sanitizeSegment(`${project.name} - export`)} - modified `;
  const stem = earlierStem.replace(/^\./u, "_.");
  // The sweep takes this project's partials under either stem: one an earlier build made (a leading dot, no
  // prefix) holds decrypted originals too (R94 after FR-638).
  for (const n of await fsp.readdir(dest)) {
    if (!PARTIAL.test(n) || !(n.startsWith(stem) || n.startsWith(earlierStem)) || activePartials.has(join(dest, n))) continue;
    const st = await fsp.lstat(join(dest, n)).catch(() => null);
    if (st?.isDirectory() && Date.now() - st.mtimeMs > STALE_PARTIAL_MS) await shredPath(join(dest, n)).catch(() => {});
  }
  // FR-966: recorded before the first readable copy, not just before the rename: a crash during a long copy leaves
  // decrypted files behind, and the log must say that an export was under way. An export stopped later keeps the entry.
  const saveId = newSaveId();
  await refuseInside();
  await appendLibraryEvent(repo, projectId, "export.project-started", { exported: allowed.length, withheld, saveId });
  await refuseInside();
  let folder = "";
  let root = "";
  for (;;) {
    const takenTop = await namesIn(dest);
    folder = withCollisionSuffix(
      `${stem}${formatModified(clock(), tz)}`,
      (n) => takenTop.has(foldName(n)) || takenTop.has(foldName(`${n}.partial`)),
      { isFile: false },
    );
    root = join(dest, `${folder}.partial`);
    try {
      // Exclusive: another export choosing the same name at the same moment takes the next one.
      await fsp.mkdir(root, { mode: 0o700 });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  const finalRoot = join(dest, folder);
  activePartials.add(root);
  // One level at a time: a working folder that was moved away or deleted meanwhile is not made again by its path, but
  // stops the export. A second one would not be known as this export's own, and its copies would stay (FR-984).
  const mkdir = async (p: string) => {
    await fsp.mkdir(p, { mode: 0o700 }).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "EEXIST") throw err;
    });
  };

  const notes: string[] = [];
  let omittedLocated = 0;
  // FR-797: left out only because the details could not be read (treated as located, R57): counted apart.
  let omittedUnread = 0;
  let filesWritten = 0;
  let omittedFiles = 0;
  let published: Awaited<ReturnType<typeof publishRecorded<void>>>;
  const work = `worker-export-${randomUUID()}`;
  const workDir = join(lib.root, ".tmp", work);
  activeTemp.add(work);
  // FR-984: which folder this export made, as it was found right after it was made. A stop clears only that folder.
  let made: FileId | undefined;
  try {
    // First, with nothing awaited since the folder was made: later the path may lead elsewhere.
    const st = await fsp.lstat(root, { bigint: true });
    made = { dev: st.dev, ino: st.ino };
    // In here, so that the folder just made goes too when one of these refuses: a lock can come after the entry above.
    if (process.platform !== "win32") await fsp.chmod(root, 0o700);
    // Not removed here: the `catch` below does that, and only if it is still the folder made.
    if (inside(await fsp.realpath(root), libReal)) throw new ExportDestinationError("Choose a folder outside the library for the export");
    const key = projectDataKey(repo, projectId);
    const getKey = (id: string) => (key && id === key.keyId ? key.key : undefined);
    const sourcesDir = join(root, "Sources");
    await mkdir(sourcesDir);
    const takenFolders = new Set<string>();
    for (const { sf, mode } of allowed) {
      const libFolder = sf.source.folder.slice(sf.source.folder.lastIndexOf("/") + 1);
      const name = withCollisionSuffix(nameOf(libFolder), (n) => takenFolders.has(foldName(n)), { isFile: false });
      takenFolders.add(foldName(name));
      const dir = join(sourcesDir, name);
      await mkdir(dir);
      await mkdir(join(dir, "files"));
      const written: string[] = [];
      const takenFiles = new Set<string>();
      /** Writes the file into the export, or `content` in its place. */
      const copyOut = async (a: Asset, sub = "", content?: string) => {
        const taken = sub ? takenDerived : takenFiles;
        const fileName = withCollisionSuffix(nameOf(a.path.slice(a.path.lastIndexOf("/") + 1)), (n) => taken.has(foldName(n)));
        taken.add(foldName(fileName));
        const src = a.linked ? a.linked.absolutePath : join(lib.root, ...a.path.split("/"));
        if (sub) await mkdir(join(dir, "files", sub));
        const to = join(dir, "files", sub, fileName);
        if (content === undefined) await copyFileAtomic(src, to, { mode: 0o600, ...(a.encrypted ? { decode: (r) => r.pipe(decryptStream(getKey)) } : {}) });
        else await writeFileAtomic(to, content, { mode: 0o600 });
        if (!sub) written.push(fileName);
        exportedAs.set(a.id, sub ? `files/${sub}/${fileName}` : `files/${fileName}`);
        filesWritten++;
        return fileName;
      };
      const exportedAs = new Map<string, string>();
      const takenDerived = new Set<string>();
      const derivedOut: Array<{ file: string; kind: string; lang?: string }> = [];
      for (const a of sf.assets) {
        if (a.role !== "original") continue;
        if (a.status === "destroyed") {
          omitted[basisOf(a)]++;
          continue;
        }
        // A post's details (first and later ones) by the project's own rule, as the JSON derivatives below: without the
        // place of the post, and as they are where they hold none (FR-1034). Not readable as details: treated as if they
        // held one, like a photo whose details cannot be read (R57).
        if (projectLocation !== "keep" && a.kind === "platform-metadata") {
          const raw = await fsp.readFile(a.linked ? a.linked.absolutePath : join(lib.root, ...a.path.split("/")));
          const text = (a.encrypted ? await decryptBytes(getKey, raw) : raw).toString("utf8");
          let details: unknown;
          try {
            details = JSON.parse(text);
          } catch {
            omittedUnread++;
            continue;
          }
          await copyOut(a, "", hasPlace(details) ? JSON.stringify(withoutPlace(details), null, 2) : undefined);
          continue;
        }
        if (mode === "keep" || !LOCATED_MEDIA.test(a.mime)) {
          await copyOut(a);
          continue;
        }
        // A verified proxy whose rule is at least as strict as the one now.
        const proxy = sf.assets.find((p) => {
          const pm = p.derivation?.params.location;
          return p.role === "derived" && p.kind === "proxy" && p.status !== "destroyed" && p.derivation?.parents.includes(a.id) && (pm === "keep" || pm === "coarsen" || pm === "strip") && stricterLocation(mode, pm) === pm;
        });
        if (proxy) {
          await copyOut(proxy);
          continue;
        }
        // No proxy: the original only if, read again, it carries no location.
        await makeInside(lib.root, workDir, 0o700);
        if (process.platform !== "win32") await fsp.chmod(workDir, 0o700);
        const ext = a.path.replace(/\.enc$/u, "").split(".").pop() ?? "bin";
        const check = join(workDir, `check-${randomUUID()}.${ext}`);
        const src = a.linked ? a.linked.absolutePath : join(lib.root, ...a.path.split("/"));
        let located = true;
        let unread = false;
        try {
          await copyFileAtomic(src, check, { mode: 0o600, ...(a.encrypted ? { decode: (r) => r.pipe(decryptStream(getKey)) } : {}) });
          const extracted = await extractMetadata(check, a.mime);
          located = mayHaveLocation(a.mime, extracted);
          unread = locationUnread(a.mime, extracted);
        } finally {
          await shredPath(check).catch(() => {});
        }
        if (!located) await copyOut(a);
        else if (unread) omittedUnread++;
        else omittedLocated++;
      }
      // Derived text (transcripts, OCR, translations): same decision, decrypted the same way (R91-3).
      for (const a of sf.assets) {
        if (a.role !== "derived" || a.status === "destroyed" || !isDerivedText(a)) continue;
        // JSON derivatives (e.g. a profile snapshot) can carry raw platform metadata with a
        // location: left out when the project hides locations (R94).
        if (projectLocation !== "keep" && /\.json(?:\.enc)?$/iu.test(a.path)) continue;
        const file = await copyOut(a, "derived");
        const lang = typeof a.derivation?.params.lang === "string" ? a.derivation.params.lang : undefined;
        derivedOut.push({ file, kind: a.kind, ...(lang ? { lang } : {}) });
      }
      await writeFileAtomic(join(dir, "source.json"), `${JSON.stringify(exportedRecord(sf, projectLocation, exportedAs, nameOf), null, 2)}\n`, { mode: 0o600 });
      await writeFileAtomic(join(dir, `${name}.md`), markdownOf(sf, written, derivedOut), { mode: 0o600 });
    }

    // 3. Reference files (the same writers as the reference export: read back exactly by our importers).
    const ids = allowed.map((x) => x.sf.source.id);
    const csl = await buildExport(repo, projectId, ids, "csl-json");
    const bib = await buildExport(repo, projectId, ids, "bibtex");
    await writeFileAtomic(join(root, "sources.csl.json"), csl.text, { mode: 0o600 });
    await writeFileAtomic(join(root, "sources.bib"), bib.text, { mode: 0o600 });

    if (withheld) notes.push(WITHHELD_NOTE(withheld));
    // The reference files follow R88's participant rules (R379, FR-A14): a source failing closed is not in them.
    const codeMissing = csl.excluded.filter((e) => e.reason === PARTICIPANT_CODE_MISSING_NOTE).length;
    if (codeMissing) {
      notes.push(
        `${plural(codeMissing, "source is", "sources are")} not in sources.bib and sources.csl.json because a participant in ${codeMissing === 1 ? "it has" : "them has"} no participant code yet.`,
      );
    }
    // No list of participants' names (an unencrypted project): the true reason and what can be done (R390 d).
    const noList = csl.excluded.filter((e) => e.reason === PARTICIPANT_NO_LIST_NOTE).length;
    if (noList) {
      notes.push(
        `${plural(noList, "source is", "sources are")} not in sources.bib and sources.csl.json because ${noList === 1 ? "it involves" : "they involve"} a participant and this project keeps no list of participants' names (it is not encrypted), so the app cannot tell which names to replace. Cite them by hand, or keep such sources in an encrypted project.`,
      );
    }
    // FR-689: an encrypted project whose list holds no name: the participant has a code, but no name is recorded to replace.
    const noNames = csl.excluded.filter((e) => e.reason === PARTICIPANT_NO_NAMES_NOTE).length;
    if (noNames) {
      notes.push(
        `${plural(noNames, "source is", "sources are")} not in sources.bib and sources.csl.json because ${noNames === 1 ? "it involves" : "they involve"} a participant and no participant's name is recorded in this project yet, so the app cannot tell which names to replace. Cite ${noNames === 1 ? "it" : "them"} by hand.`,
      );
    }
    if (omittedLocated) {
      notes.push(
        `${plural(omittedLocated, "file with a location was", "files with a location were")} left out: this project hides locations and no viewing copy without the location exists yet.`,
      );
    }
    if (omittedUnread) {
      notes.push(
        `${plural(omittedUnread, "file whose details could not be read was", "files whose details could not be read were")} left out: the app treats ${omittedUnread === 1 ? "it" : "them"} as if ${omittedUnread === 1 ? "it" : "they"} contained location data, and this project hides locations.`,
      );
    }
    for (const basis of DESTROYED_BASES) if (omitted[basis]) notes.push(DESTROYED_NOTE[basis](omitted[basis], lossDates));
    if (notes.length) await writeFileAtomic(join(root, "notes.txt"), `${notes.join("\n")}\n`, { mode: 0o600 });
    omittedFiles = omittedLocated + omittedUnread + DESTROYED_BASES.reduce((n, b) => n + omitted[b], 0);
    published = await publishRecorded(
      repo,
      projectId,
      "export.project",
      { exported: allowed.length, withheld, files: filesWritten, omittedFiles },
      async () => {
        await refuseInside();
        await renameWithRetry(root, finalRoot);
      },
      saveId,
    );
  } catch (err) {
    // A failed export leaves nothing half-written behind (decrypted files overwritten first). Only the .partial folder:
    // a rename that reported a failure can have worked, and the finished folder is never removed (FR-966). And only the
    // folder this export made (FR-984): another one at that path is left as it is, and when the look that notes which
    // folder was made has failed, nothing is removed.
    if (made !== undefined) await shredPath(root, made).catch(() => {});
    throw err;
  } finally {
    activePartials.delete(root);
    await shredPath(workDir).catch(() => {});
    activeTemp.delete(work);
  }
  // Only the "finished" entry failed: the folder is whole and stays, so the export succeeded, and the last note says what
  // the log lacks. Whatever that failure was, it is never answered as a failed or a cancelled export: those sentences say
  // that the export could not be completed, or that none was made. The note goes to the caller only: notes.txt was
  // written before the folder got its name.
  return { path: finalRoot, exported: allowed.length, withheld, omittedFiles, notes: published.finished ? notes : [...notes, PROJECT_EXPORT_UNFINISHED_NOTE] };
}
