/** Reading sources (and their extracted text) from the library's files for indexing. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Annotation, SourceFile } from "@ao/core";
import { readCommentText } from "../capture/comment-original.js";
import { decryptBytes, readMaybe, readSourceRecord } from "../repo/io.js";
import { joinAnnotations, setAsideFiles } from "../repo/joined-annotations.js";

export type ProjectKey = { key: Uint8Array; keyId: string };

/**
 * The SourceFile in `dir` (source.json, or source.json.enc with `k`) with its annotations (from
 * annotations.json(.enc), R74 I4, so their text can be indexed); null when there is none.
 */
export async function readSource(dir: string, k: ProjectKey | null | undefined, opts: { annotations?: boolean } = {}): Promise<SourceFile | null> {
  let sf: SourceFile;
  if (k) {
    const raw = await readSourceRecord(join(dir, "source.json.enc"));
    if (!raw) return null;
    const text = await decryptBytes((id) => (id === k.keyId ? k.key : undefined), raw);
    sf = SourceFile.parse(JSON.parse(text.toString("utf8")));
  } else {
    const raw = await readSourceRecord(join(dir, "source.json"));
    if (!raw) return null;
    sf = SourceFile.parse(JSON.parse(raw.toString("utf8")));
  }
  return opts.annotations === false ? sf : withAnnotations(dir, sf, k);
}

/**
 * `sf` with the annotations kept in its folder's annotations.json(.enc) when source.json lists
 * only their count. Read as the repository reads them (R77): a missing, damaged or undecryptable
 * file gives no annotations (the repository raises the warning when the source is opened), and says
 * so as the repository does, by the missing hash (see SourceFile, FR-1005). Those the record holds beside the count (a
 * list begun anew) are given either way, joined with the file's when it can be read. A set-aside file stands for a lost count, as there.
 */
export async function withAnnotations(dir: string, sf: SourceFile, k: ProjectKey | null | undefined): Promise<SourceFile> {
  const { annotationsSha256: _read, ...rest } = sf;
  const deleted = sf.deletedAnnotationKeys ?? [];
  const aside = (!sf.annotationCount || (!sf.annotations.length && deleted.length > 0)) && (await setAsideFiles(dir)).length > 0;
  if (!sf.annotationCount && !aside) return sf;
  const unread = { ...rest, annotationCount: sf.annotationCount ?? 0 };
  try {
    let raw = await readMaybe(join(dir, k ? "annotations.json.enc" : "annotations.json"));
    if (!raw) return unread;
    if (k) raw = await decryptBytes((id) => (id === k.keyId ? k.key : undefined), raw);
    const held = Annotation.array().parse(JSON.parse(raw.toString("utf8")));
    const annotations = sf.annotations.length || aside ? joinAnnotations(held, sf.annotations, sf.annotations, deleted, true) : held;
    return { ...sf, annotations, annotationCount: sf.annotationCount || held.length, annotationsSha256: sf.annotationsSha256 ?? createHash("sha256").update(raw).digest("hex") };
  } catch {
    return unread;
  }
}

/** Plain text of a WebVTT transcript: no header, cue ids, timings, notes or markup. */
export function stripVtt(vtt: string): string {
  const out: string[] = [];
  let skipBlock = false;
  for (const raw of vtt.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      skipBlock = false;
      continue;
    }
    if (skipBlock || /^WEBVTT/.test(line)) continue;
    if (/^(NOTE|STYLE|REGION)(\s|$)/.test(line)) {
      skipBlock = true;
      continue;
    }
    if (line.includes("-->") || /^\d+$/.test(line)) continue;
    out.push(line.replace(/<[^>]*>/g, ""));
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * What reading a source's text files gave (R863 2), told apart because the index treats them differently:
 * - `read`: text was read (from at least one kind) and is indexed;
 * - `none`: the source has no LIVE text file of any kind (none ever, or every one destroyed): its indexed text is cleared;
 * - `unreadable`: a live text file exists but nothing could be read at this moment (the file cannot be read, or it is
 *   sealed and no key is at hand): an ordinary re-index keeps what the index holds, a destruction does not (R863 3).
 */
export type ExtractedText = { state: "read"; text: string } | { state: "none" } | { state: "unreadable" };

/** The original a derived file was made from, through the versions between; itself when that is not known. */
function originOf(sf: SourceFile, a: SourceFile["assets"][number]): string {
  let at = a;
  for (let i = 0; i < 16 && at.role === "derived"; i++) {
    const parent = at.derivation?.parents[0];
    if (parent === undefined) return "";
    const next = sf.assets.find((x) => x.id === parent);
    if (!next) return parent;
    at = next;
  }
  return at.id;
}

/**
 * For each original of the source, the text of the newest LIVE file made from it of kind `ocr-text` (plain text), of
 * kind `transcript` (.vtt is stripped to its words) and of kind `page-text` (a saved page's text, plain), decrypted when
 * needed (FR-1011: a source merged from two has a text for each file). A destroyed asset is never text (R863 1): its record stays as evidence, but it is
 * not a candidate. Unreadable assets are skipped.
 */
export async function readExtractedText(root: string, sf: SourceFile, k: ProjectKey | null | undefined): Promise<ExtractedText> {
  const parts: string[] = [];
  let live = false;
  for (const kind of ["ocr-text", "transcript", "page-text"]) {
    // A transcript's segments.json sits next to its .vtt with the same kind; only the text forms count.
    const cands = sf.assets.filter((a) => a.role === "derived" && a.kind === kind && a.mime !== "application/json" && a.status !== "destroyed");
    if (cands.length === 0) continue;
    live = true;
    const newestOf = new Map<string, (typeof cands)[number]>();
    for (const a of cands) {
      const origin = originOf(sf, a);
      const best = newestOf.get(origin);
      if (!best || (a.derivation?.at ?? "") >= (best.derivation?.at ?? "")) newestOf.set(origin, a);
    }
    for (const newest of newestOf.values()) {
      try {
        let raw = await readMaybe(join(root, ...newest.path.split("/")));
        if (!raw) continue;
        if (newest.encrypted) {
          if (!k) continue;
          raw = await decryptBytes((id) => (id === k.keyId ? k.key : undefined), raw);
        }
        const text = raw.toString("utf8");
        parts.push(/\.vtt(\.enc)?$/i.test(newest.path) ? stripVtt(text) : text);
      } catch {
        // unreadable derived file: index the rest
      }
    }
  }
  if (parts.length) return { state: "read", text: parts.join("\n") };
  return live ? { state: "unreadable" } : { state: "none" };
}

/**
 * The text an ordinary index write passes on (`indexSource`'s `extractedText`): the text read; the empty text when the
 * source has no live text file (cleared, never kept); undefined — keep what the index holds — only when a live text
 * file exists and nothing could be read at this moment.
 */
export function textToIndex(r: ExtractedText): string | undefined {
  if (r.state === "read") return r.text;
  return r.state === "none" ? "" : undefined;
}

/** The text a destruction's re-index passes on (R863 3): what can be read of the live text files, else the empty text; never "keep". */
export function textAtDestruction(r: ExtractedText): string {
  return r.state === "read" ? r.text : "";
}

/** The project and physical source folder being indexed, independently of source.json. */
interface Location {
  projectId: string;
  project: string;
  folder: string;
  signal?: AbortSignal;
  canRead?: () => boolean;
}

/** Comments fail closed independently of the R863 keep/clear decision for extracted text. */
export async function readIndexTexts(
  root: string, sf: SourceFile, k: ProjectKey | null | undefined, location: Location | undefined, replacement?: string,
): Promise<{ extracted?: string; comments?: string }> {
  const extracted = replacement ?? textToIndex(await readExtractedText(root, sf, k));
  if (k !== undefined && location && sf.assets.some((a) => a.commentsSearchable && a.status !== "destroyed")) {
    try {
      const comments = await readCommentText({
        root, ...location, sourceId: sf.source.id, key: k, signal: location.signal ?? AbortSignal.timeout(15_000),
      }, sf);
      if (comments !== undefined) return { extracted, comments };
    } catch {
      // Never keep a previous thread, fall back to older bytes or expose a file error.
    }
  }
  return { extracted };
}
