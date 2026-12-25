/**
 * Copy-as-citation and bibliography export (spec 8.3 "Universal", R90 a), with the citation engine
 * of Task 28: bundled styles render in-process, imported (custom) styles only in the sandbox
 * (citation/custom-styles.ts → sandbox.ts).
 *
 *   - `citeSources` — one in-text citation (a cluster) of the given sources, each with an optional
 *     anchor whose locator (page, timestamp …) is cited (locatorFromAnchor).
 *   - `exportBibliography` — the bibliography of a selection (source ids, a collection with its
 *     subcollections, or a tag) written atomically (0600) to `<Library>/Exports/<project> -
 *     bibliography - <style> - modified <YYYY-MM-DD HHmm>.<html|rtf|txt>` (or into the folder `dest`):
 *     html as a small UTF-8 document, rtf as an RTF document (`{\rtf1 …}`), text one entry per line.
 *
 * Governance: every source is evaluated with `evaluate({action:'export', export:{identifiable,
 * hasLocation:false}})` (authorizeProcessing: a deny is audited and refuses the whole request,
 * PolicyDeniedError). Under `deidentified-only` identifiable sources are left out and the result
 * says so ("1 source withheld by project policy"). Participant rules (R88 I2, wired here from the
 * project's governance; the reference exports use the same rules, R379 FR-A14): the pseudonym map (keys/pseudonyms.json.enc) plus each participant's
 * identifying details (name / handle fields) map people to their participant codes; in a project
 * that holds identifiable data and pseudonymizes names, every creator of an identifiable source must
 * have a code (requireParticipantCodes; a source linked to participants always does) — otherwise
 * the request fails (ParticipantCodeMissingError) rather than print a name. Whether the project
 * pseudonymizes is the engine's own decision (a `store` of identifiable data carries the
 * `pseudonymize-names` condition, R92), not a reading of the settings here.
 *
 * Audit: `export.citation` / `export.bibliography` with the style id, format and counts; never a
 * path, title or name. A bibliography also has `export.bibliography-started` just before its file can
 * appear, joined to `export.bibliography` by a random `saveId` (FR-966). "Started" alone means that the
 * save was attempted and the log cannot say whether the file is there.
 */
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { toUSVString } from "node:util";
import {
  BIBLIO_FIELDS,
  ParticipantCodeMissingError,
  datedFileName,
  locatorFromAnchor,
  sanitizeSegment,
  toCslItem,
  withCollisionSuffix,
  type Anchor,
  type CitationFormat,
  type CitationItemInput,
  type CslItem,
  type SourceFile,
} from "@ao/core";
import { IN_LIBRARY_TEXT } from "@ao/shared";
import { renderBibliographyIn, renderCitationIn } from "../citation/custom-styles.js";
import { CitationConsumer, recordBytes } from "./citation-consumer.js";
import { isTempNameOf, writeFileAtomic } from "../fs/atomic.js";
import { exportDestinationInsideLibrary, folderId, realOrNearest } from "../fs/inside-library.js";
import { needsUtf16 } from "../helper-frames.mjs";
import { InvalidInputError, NotFoundError } from "../repo/errors.js";
import { participantNames } from "../repo/pseudonyms.js";
import { foldName, namesIn } from "../repo/io.js";
import {
  appendLibraryEvent,
  authorizeProcessing,
  projectCollectionsAndTags,
  projectEncrypted,
  projectPseudonymMap,
  pseudonymizesIdentifiable,
  repoLibrary,
  saveBibliography,
  type Repo,
} from "../repo/repo.js";

/** "1 source withheld by project policy" / "3 sources withheld by project policy". */
export const WITHHELD_NOTE = (n: number): string => `${n} ${n === 1 ? "source" : "sources"} withheld by project policy`;

/** FR-966 (R1154, word for word): the file is saved, and only its "finished" audit entry could not be written. */
export const BIBLIOGRAPHY_UNFINISHED_NOTE = "The bibliography was saved, but the audit log shows only that the save was started.";

export type BibliographySelection = { sourceIds: string[] } | { collectionId: string } | { tagId: string };

export interface CiteRef {
  sourceId: string;
  /** Where in the source: its locator is cited (page, timestamp …). */
  anchor?: Anchor;
}

export interface CiteOptions {
  /** BCP-47 language of the document the citation goes into (default: the project's first target language, else en-US). */
  lang?: string;
  /** @internal Settles when the service has finished or discarded this HTTP response. */
  responseDone?: Promise<void>;
  /** @internal Estimated bytes retained by the original HTTP request and parsed anchors. */
  requestBytes?: number;
}

export interface BibliographyResult {
  content: string;
  /** Where the file was written. */
  path?: string;
  /** Sources left out by the project's rules. */
  withheld: number;
  /** What the person is told about this save: also in `content`, except BIBLIOGRAPHY_UNFINISHED_NOTE. */
  notes: string[];
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (s: string) => s.replace(/[&<>"']/gu, (c) => ESC[c]!);
/** Plain ASCII text for RTF (the notes are ours, but stay safe): `\ { }` escaped, non-ASCII as \uN?. */
const escapeRtf = (s: string) =>
  [...s].map((c) => (c === "\\" || c === "{" || c === "}" ? `\\${c}` : c.charCodeAt(0) > 126 ? `\\u${(c.codePointAt(0)! << 16) >> 16}?` : c)).join("");

/**
 * The participant rules from the project's governance (R88 I2): the pseudonym map plus the
 * participants' identifying names, whether identifiable sources must cite codes only, and whether the
 * project can keep a list of participants' names at all (`keepsNameList`: only an encrypted one does;
 * R390 d tells "no list" apart from "a participant without a code" by it).
 */
export async function participantRules(
  repo: Repo,
  projectId: string,
): Promise<{ pseudonyms: Map<string, string>; requireCodes: boolean; keepsNameList: boolean }> {
  // The engine's own condition decides (unreadable governance: the strictest reading).
  const requireCodes = await pseudonymizesIdentifiable(repo, projectId);
  // The list the folder names use too (repo/pseudonyms.ts participantNames, R387 d).
  const pseudonyms = participantNames(await projectPseudonymMap(repo, projectId), (await repo.getFieldwork(projectId)).participants);
  return { pseudonyms, requireCodes, keepsNameList: projectEncrypted(repo, projectId) };
}

type CitationRecord = Parameters<typeof toCslItem>[0] & { identifiable: boolean };

/** Keep the result of the original integrity-checked read, limited to the fields used below. */
function citationRecord({ source: s, assets }: SourceFile): CitationRecord {
  const { id, type, title, creators, identifiers, container, publisher, issued, accessed, citationKey, participantIds } = s;
  const record: CitationRecord = {
    source: { id, type, title, creators, identifiers, container, publisher, issued, accessed, citationKey, participantIds },
    identifiable: s.provenance.identifiable,
    assets: type === "social-post" ? assets.map(({ role, kind, mime }) => ({ role, kind, mime })) : [],
  };
  for (const field of BIBLIO_FIELDS) if (s[field] !== undefined) record.source[field] = s[field];
  return record;
}

interface Prepared {
  /** Allowed sources, in the order asked. */
  allowed: CitationRecord[];
  withheld: number;
  rules: Awaited<ReturnType<typeof participantRules>>;
  lang: string;
}

/**
 * FR-804: one source as a CSL item, refused as the reference export decides (refman-export.ts): a source with a
 * participant in a project that keeps no list of names (an unencrypted one) is refused for that reason, `no-list`.
 */
function cslItemOf({ rules, lang }: Pick<Prepared, "rules" | "lang">, sf: CitationRecord): CslItem {
  try {
    return toCslItem(sf, {
      citationLanguage: lang,
      translatedTitles: "off",
      script: "original",
      pseudonyms: rules.pseudonyms,
      requireParticipantCodes: rules.requireCodes && sf.identifiable,
    });
  } catch (err) {
    if (err instanceof ParticipantCodeMissingError && !rules.keepsNameList && sf.source.participantIds.length > 0) throw new ParticipantCodeMissingError("no-list");
    throw err;
  }
}

const idOf = (entry: string | CiteRef) => typeof entry === "string" ? entry : entry.sourceId;

/**
 * Take the complete policy selection before any source read can yield to the caller.
 * Try to charge the selection, source map and arrays first. If that fails, the policy
 * pass still needs this one set of existing string references outside the helper
 * allowance. It scales with distinct IDs. No custom render can then be admitted.
 */
function unique(entries: string[] | CiteRef[], consumer: CitationConsumer): Set<string> {
  let bytes = 0;
  for (const entry of entries) bytes += 160 + 2 * idOf(entry).length;
  consumer.reserve(bytes);
  const ids = new Set<string>();
  for (const entry of entries) ids.add(idOf(entry));
  return ids;
}

/** Evaluates the export of each source; deidentified-only leaves identifiable ones out. */
async function prepare(repo: Repo, projectId: string, ids: Iterable<string>, op: string, consumer: CitationConsumer, lang?: string): Promise<Prepared> {
  const project = repo.getProject(projectId);
  const docLang = lang ?? project.targetLanguages[0] ?? "en-US";
  const allowed: CitationRecord[] = [];
  let withheld = 0;
  let empty = true;
  let refused: { requireCodes: boolean } | undefined;
  let participantFailure: { error: unknown } | undefined;
  for (const id of ids) {
    empty = false;
    const sf = await repo.getSource(projectId, id);
    const d = await authorizeProcessing(
      repo,
      projectId,
      { action: "export", export: { identifiable: sf.source.provenance.identifiable, hasLocation: false } },
      { op, entity: { type: "source", id } },
    );
    if (d.result === "allow_with_conditions" && d.conditions.some((c) => c.type === "deidentified-only")) {
      withheld++;
      continue;
    }
    if (participantFailure) continue;
    if (refused && !sf.source.participantIds.length && !(refused.requireCodes && sf.source.provenance.identifiable)) continue;
    if (!allowed.length && !refused) consumer.begin();
    const record = citationRecord(sf);
    if (await consumer.retain(recordBytes(record))) {
      allowed.push(record);
      continue;
    }

    // A failed reservation rules out rendering. Check the already charged prefix and the
    // current source, then discard them. Don't keep an uncharged names map across reads.
    // A later source denial or read error still wins over the first participant refusal.
    try {
      const rules = await participantRules(repo, projectId);
      refused = { requireCodes: rules.requireCodes };
      const prep = { rules, lang: docLang };
      for (const earlier of allowed) cslItemOf(prep, earlier);
      cslItemOf(prep, record);
    } catch (error) {
      participantFailure = { error };
    }
    allowed.length = 0;
  }
  if (empty) {
    // Nothing selected: the export is still a decision of the project's rules.
    await authorizeProcessing(repo, projectId, { action: "export", export: { identifiable: false, hasLocation: false } }, { op, entity: { type: "project", id: projectId } });
  }
  if (participantFailure) throw participantFailure.error;
  consumer.check();
  const rules = await participantRules(repo, projectId);
  if (allowed.length) {
    let mapBytes = 0;
    for (const [key, value] of rules.pseudonyms) mapBytes += 128 + (key.length + value.length) * 2;
    if (!await consumer.retain(mapBytes)) {
      for (const record of allowed) cslItemOf({ rules, lang: docLang }, record);
      consumer.check();
    }
  }
  return { allowed, withheld, rules, lang: docLang };
}

/**
 * One in-text citation of `refs` (copy as citation) in `styleId`. Sources the project's rules
 * withhold are left out, and the text ends with a note saying how many ("[1 source withheld by
 * project policy]"). Audited as `export.citation`.
 */
export async function citeSources(
  repo: Repo,
  projectId: string,
  refs: CiteRef[],
  styleId: string,
  format: CitationFormat,
  opts: CiteOptions = {},
): Promise<string> {
  const consumer = new CitationConsumer(repoLibrary(repo), styleId, opts.responseDone, opts.requestBytes);
  try {
    const prep = await prepare(repo, projectId, unique(refs, consumer), "export.citation", consumer, opts.lang);
    // Check every original source once, even if a caller edited refs during a read.
    const byId = new Map<string, { item: CslItem; charged: number }>();
    for (const sf of prep.allowed) {
      const item = cslItemOf(prep, sf);
      const charged = recordBytes(item);
      if (await consumer.retain(charged)) byId.set(item.id, { item, charged });
    }
    consumer.check();
    const items: CitationItemInput[] = [];
    for (const r of refs) {
      const source = byId.get(r.sourceId);
      if (!source) continue;
      const loc = r.anchor ? locatorFromAnchor(r.anchor) : undefined;
      const entry = { item: source.item, ...(loc ? { locator: loc.locator, label: loc.label } : {}) };
      // The map paid for this item's first occurrence. The sandbox counts every repetition.
      if (await consumer.retain(recordBytes(entry) + 128 - source.charged)) items.push(entry);
      source.charged = 0;
    }
    consumer.check();
    const text = items.length ? await renderCitationIn(repoLibrary(repo), items, styleId, format, prep.lang, consumer.handoff) : "";
    // `refs` may name one source twice (two locators); withheld counts sources.
    const withheld = prep.withheld;
    let content = text;
    if (withheld) {
      consumer.format(2 * text.length + 4096);
      const note = `[${WITHHELD_NOTE(withheld)}]`;
      const marked = format === "html" ? `<span class="ao-withheld">${escapeHtml(note)}</span>` : format === "rtf" ? escapeRtf(note) : note;
      content = text ? `${text} ${marked}` : marked;
    }
    consumer.output(content, false);
    await appendLibraryEvent(repo, projectId, "export.citation", { style: styleId, format, exported: items.length, withheld });
    return content;
  } finally {
    consumer.finish();
  }
}

/** The source ids a selection names: as given; a collection with its subcollections; a tag. */
async function selected(repo: Repo, projectId: string, selection: BibliographySelection, consumer: CitationConsumer): Promise<Iterable<string>> {
  if ("sourceIds" in selection) return unique(selection.sourceIds, consumer);
  // listSourceIds copies the keys of the repository's map. Compact that private, unique
  // list in place, charging its slots before reading the collection or the first source.
  const ids = repo.listSourceIds(projectId);
  consumer.reserve(ids.length * 16);
  let count = 0;
  if ("collectionId" in selection) {
    const { collections } = await projectCollectionsAndTags(repo, projectId);
    if (!collections.some((c) => c.id === selection.collectionId)) throw new NotFoundError("Collection", selection.collectionId);
    const wanted = new Set([selection.collectionId]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const c of collections) if (c.parentId && wanted.has(c.parentId) && !wanted.has(c.id)) (wanted.add(c.id), (grew = true));
    }
    for (const id of ids) if ((await repo.getSource(projectId, id)).source.collectionIds.some((c) => wanted.has(c))) ids[count++] = id;
  } else {
    for (const id of ids) if ((await repo.getSource(projectId, id)).source.tagIds.includes(selection.tagId)) ids[count++] = id;
  }
  ids.length = count;
  let bytes = 0;
  for (const id of ids) bytes += 144 + 2 * id.length;
  consumer.reserve(bytes);
  return ids;
}

const EXT: Record<CitationFormat, string> = { html: "html", rtf: "rtf", text: "txt" };

/** Two linear passes. A short line costs no retained object, even with millions of newlines. */
function rtf(body: string, notes: string[], consumer: CitationConsumer): string {
  const head = "{\\rtf1\\ansi\\uc1\\deff0{\\fonttbl{\\f0 Times New Roman;}}\\f0\\fs24\n";
  const walk = (put: (s: string) => void) => {
    put(head);
    let first = true;
    const line = (s: string) => {
      if (!first) put("\n");
      put(s);
      put("\\par");
      first = false;
    };
    for (let i = 0; i < body.length; ) {
      const n = body.indexOf("\n", i);
      const part = body.slice(i, n === -1 ? body.length : n);
      if (part.trim()) line(part);
      if (n === -1) break;
      i = n + 1;
    }
    for (const note of notes) line(escapeRtf(note));
    put("\n}\n");
  };
  let units = 0;
  walk((s) => { units += s.length; });
  const wide = needsUtf16(body);
  const encoding = wide ? "utf16le" : "latin1";
  const bytes = units * (wide ? 2 : 1);
  consumer.format(bytes + 2 * units);
  const out = Buffer.allocUnsafe(bytes);
  let offset = 0;
  walk((s) => { offset += out.write(s, offset, encoding); });
  const result = out.toString(encoding, 0, offset);
  consumer.formatted(bytes);
  return result;
}

function document(body: string, format: CitationFormat, notes: string[], consumer: CitationConsumer): string {
  if (format === "rtf") return rtf(body, notes, consumer);
  consumer.format(2 * body.length + 4096);
  if (format === "html") {
    const extra = notes.map((n) => `<p class="ao-withheld">${escapeHtml(n)}</p>\n`).join("");
    return `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>Bibliography</title>\n</head>\n<body>\n${body}\n${extra}</body>\n</html>\n`;
  }
  return `${body}${notes.length ? `\n\n${notes.join("\n")}` : ""}\n`;
}

// Separate repositories in this process can share a destination. Hold it only from the
// listing through publication. Keep the real path as well as the disk identity so callers
// still agree if one stat fails. A failed publication must let the next writer proceed.
const publishing = new Map<string, Promise<string>>();

async function publishIn(dir: string, write: (sameFolder: () => Promise<boolean>) => Promise<string>): Promise<string> {
  const destination = () => Promise.all([realOrNearest(dir), folderId(dir)]);
  const [real, id] = await destination();
  const sameFolder = async () => {
    const [currentReal, currentId] = await destination();
    return real === currentReal && id?.dev === currentId?.dev && id?.ino === currentId?.ino;
  };
  const keys = [foldName(real)];
  if (id) keys.push(`${id.dev}:${id.ino}`);
  const next = Promise.allSettled(keys.map((key) => publishing.get(key))).then(() => write(sameFolder));
  for (const key of keys) publishing.set(key, next);
  try {
    return await next;
  } finally {
    for (const key of keys) if (publishing.get(key) === next) publishing.delete(key);
  }
}

// FR-036: a move uses the same atomic temp suffix, so leave room for it in the saved
// name. Keep the entire original date and let each actual collision number set the
// remaining budget. Either spelling on disk reserves that number.
function shorterBibliographyName(stem: string, dated: string, taken: Set<string>, maxBytes: number): string {
  const date = dated.slice(dated.lastIndexOf(" - modified "), dated.lastIndexOf("."));
  const fit = (name: string) => {
    const tail = date + name.slice(name === dated ? name.lastIndexOf(".") : name.lastIndexOf(" ("));
    return toUSVString(sanitizeSegment(stem, maxBytes - Buffer.byteLength(tail))) + tail;
  };
  const free = withCollisionSuffix(dated, (name) => taken.has(foldName(name)) || taken.has(foldName(fit(name))));
  return fit(free);
}

/**
 * The bibliography of `selection` in `styleId`, written to Exports/ (or the folder `dest`) under a
 * dated name. Throws PolicyDeniedError when the project's rules refuse it (nothing is written), and InvalidInputError
 * when the folder (`dest`, or the default `Exports`) lies inside the open library's own folder other than its
 * `Exports` folder (R390 c, R408 c, FR-691; nothing is made or written).
 */
export async function exportBibliography(
  repo: Repo,
  projectId: string,
  selection: BibliographySelection,
  styleId: string,
  format: CitationFormat,
  dest?: string,
  opts: CiteOptions = {},
): Promise<BibliographyResult> {
  if (!(format in EXT)) throw new TypeError(`unknown format "${String(format)}"`);
  // The folder written to is never inside the open library's own folder, its `Exports` folder apart (R390 c, R408 c;
  // the reference export's check: by real path, links followed): a folder the researcher names, and the default
  // `Exports` too (FR-691: replaced by a link that leads into a project, it is refused). Refused before anything is
  // evaluated, made, written or audited.
  const lib = repoLibrary(repo);
  const dir = dest ?? join(lib.root, "Exports");
  const checkDestination = async () => {
    if (await exportDestinationInsideLibrary(dir, lib)) throw new InvalidInputError(IN_LIBRARY_TEXT.exportFile);
  };
  const consumer = new CitationConsumer(lib, styleId, opts.responseDone, opts.requestBytes);
  try {
    await checkDestination();
    const project = repo.getProject(projectId);
    const ids = await selected(repo, projectId, selection, consumer);
    const prep = await prepare(repo, projectId, ids, "export.bibliography", consumer, opts.lang);
    const items: CslItem[] = [];
    // Replace each record with its CSL item. Do not retain both complete arrays.
    prep.allowed.reverse();
    while (prep.allowed.length) {
      const sf = prep.allowed.pop()!;
      const item = cslItemOf(prep, sf);
      // A trimmed CSL name can still keep its entire original string alive. Keep the
      // larger charge even after replacing the source with its CSL item.
      if (await consumer.retain(Math.max(0, recordBytes(item) - recordBytes(sf)))) items.push(item);
    }
    consumer.check();
    const body = items.length ? await renderBibliographyIn(lib, items, styleId, format, prep.lang, consumer.handoff) : "";
    const notes = prep.withheld ? [WITHHELD_NOTE(prep.withheld)] : [];
    const content = document(body, format, notes, consumer);
    consumer.output(content, true);

    const details = { style: styleId, format, exported: items.length, withheld: prep.withheld };
    const { path, finished } = await saveBibliography(repo, projectId, details, async (clock, tz, started, stillWritable) => {
      await checkDestination();
      stillWritable(); // FR-979, A5: no folder is made in the place of a library that is gone
      await fsp.mkdir(dir, { recursive: true });
      return publishIn(dir, async (sameFolder) => {
        // A link can change while waiting, listing names or opening the temporary file.
        // This turn only owns the original folder. Keep the first open error on retry.
        const recheck = async (failure?: unknown) => {
          await checkDestination();
          if (!await sameFolder()) {
            stillWritable(); // FR-979, A5: a library that is gone with its Exports folder is refused as read-only
            throw failure ?? Object.assign(new Error("That file or folder cannot be written to."), { code: "EPERM" });
          }
        };
        await recheck();
        await started();
        await recheck();
        const taken = await namesIn(dir);
        // Node replaces lone surrogates with U+FFFD in paths. Compare and publish that same name.
        const stem = `${project.name} - bibliography - ${styleId}`;
        const dated = toUSVString(datedFileName(stem, clock(), EXT[format], tz));
        const name = withCollisionSuffix(dated, (n) => taken.has(foldName(n)));
        const file = join(dir, name);
        const write = async (path: string, failure?: unknown) => {
          await recheck(failure);
          stillWritable(); // FR-979, A5: a library lost during those looks gets no file
          await writeFileAtomic(path, content, { mode: 0o600 });
          return path;
        };
        try {
          return await write(file);
        } catch (error) {
          // Keep the full name wherever it works. Retry only a failed open of this
          // exact temporary file, before publication, and only once.
          const e = error as NodeJS.ErrnoException;
          if (e?.code !== "ENAMETOOLONG" || e.syscall !== "open" || typeof e.path !== "string") throw error;
          // Node can report lone surrogates in the folder as U+FFFD, still one UTF-16 unit each.
          if (!isTempNameOf(e.path, file) && !isTempNameOf(e.path, toUSVString(file))) throw error;
          const maxBytes = 255 - Buffer.byteLength(e.path.slice(file.length));
          if (Buffer.byteLength(name) <= maxBytes) throw error;
          await recheck(error);
          const shorter = shorterBibliographyName(stem, dated, await namesIn(dir), maxBytes);
          return write(join(dir, shorter), error);
        }
      });
    });
    return { content, path, withheld: prep.withheld, notes: finished ? notes : [...notes, BIBLIOGRAPHY_UNFINISHED_NOTE] };
  } finally {
    consumer.finish();
  }
}
