/**
 * What the governance screen knows about the rules file (spec 6.3): the defaults, what each
 * profile requires (mirrors packages/core/src/governance/profiles/*.yaml — the service is the
 * authority and reports violations on save), which direction is "looser" for each control, and
 * edits to the YAML text that keep its comments.
 */
import { isAlias, isCollection, isMap, isNode, isPair, isScalar, isSeq, parseDocument, visit, type Alias, type Document, type Node, type Pair, type Scalar, type YAMLMap } from "yaml";
import { captureBasis } from "@ao/core/blank";
import { effectivePolicy } from "@ao/core/governance/merge";
import { ACQUIRE_METHODS, CAPTURE_METHODS, DEFAULT_GOVERNANCE, PartialGovernanceSchema } from "@ao/core/governance/schema";
import type { Profile } from "../api/governance";

export const PROFILES: Array<{ id: Profile; label: string }> = [
  { id: "irb", label: "University IRB" },
  { id: "gdpr", label: "GDPR" },
  { id: "hipaa", label: "HIPAA" },
  { id: "dmp", label: "Funder DMP" },
];
export const PROFILE_LABEL: Record<Profile, string> = { irb: "IRB", gdpr: "GDPR", hipaa: "HIPAA", dmp: "Funder DMP" };

export const RESIDENCY_KINDS = ["device", "removable", "network", "cloud_folder", "own_server", "cloud"] as const;
export const RESIDENCY_LABEL: Record<(typeof RESIDENCY_KINDS)[number], string> = {
  device: "This computer",
  removable: "Removable drives",
  network: "Network storage",
  cloud_folder: "Approved cloud-synced folders",
  own_server: "The project's own server",
  cloud: "Public cloud",
};
export const PROCESSING_OPS = ["ocr", "image_proxy", "video_proxy", "metadata_lookup", "transcription", "translation", "agent"] as const;
export const PROCESSING_LABEL: Record<(typeof PROCESSING_OPS)[number], string> = {
  ocr: "Text recognition (OCR)",
  image_proxy: "Image viewing copies",
  video_proxy: "Video viewing copies",
  metadata_lookup: "Metadata lookups",
  transcription: "Transcription",
  translation: "Translation",
  agent: "Research agents",
};
/** What the media helper does on this computer: for an encrypted project it needs an unencrypted copy (decision 38 b). */
export const HELPER_OPS: ReadonlySet<(typeof PROCESSING_OPS)[number]> = new Set(["ocr", "image_proxy", "video_proxy", "transcription"] as const);
/** Every capture method the rules know (the core schema's own list, so the form cannot miss one). */
export { CAPTURE_METHODS };
export type CaptureMethod = (typeof CAPTURE_METHODS)[number];
/** Each capture method in plain words (D11). */
export const CAPTURE_LABEL: Record<CaptureMethod, string> = {
  browser_capture: "Browser capture: pages and posts saved with the browser extension",
  page_fetch: "Pasted addresses: web pages the app opens and saves in its own browser",
  downloader: "Downloader: videos and posts saved from their links on the Capture screen",
  official_api: "A platform's official interface (API)",
  manual_upload: "Files you add yourself: dropped, added by path, or imported from a folder or ZIP archive",
  zotero_import: "Import from Zotero",
  refman_import: "Import from a reference file (BibTeX, RIS, CSL-JSON, Zotero RDF)",
  calibre_import: "Import from a Calibre library",
  device_import: "Import from a camera or phone folder",
};
/** The three ways of acquiring (Find and acquire): a list of their own, `acquireMethods`, all allowed by default. */
export { ACQUIRE_METHODS };
export type AcquireMethod = (typeof ACQUIRE_METHODS)[number];
export const ACQUIRE_LABEL: Record<AcquireMethod, string> = {
  reference_lookup: "Find and acquire: records completed from a reference you type",
  free_copy: "Free legal copies (arXiv, Europe PMC, Semantic Scholar, open-access books, the Internet Archive, Unpaywall)",
  library_access: "Through your library's sign-in",
};
/** The methods that capture from the web: what a capture also needs (R41) is said next to them. */
export const WEB_CAPTURE_METHODS: readonly CaptureMethod[] = ["browser_capture", "page_fetch", "downloader", "official_api"];
export const WEB_LEGAL_CATEGORY = "social-media";
export const PAGE_LEGAL_CATEGORY = "web-page";
/** FR-845: files a person adds themselves, and the name the rules file first had for them (R57). */
const FILES_LEGAL_CATEGORY = "manual-upload";
const OLD_FILES_LEGAL_CATEGORY = "manual_upload";
export const FILES_BASIS_PATH = `consent.defaultLegalBasis.${FILES_LEGAL_CATEGORY}`;
/** The hint of the field in the "New project" box, and the first part of the one on the Governance screen. */
export const FILES_BASIS_EXAMPLE = "For example: Public task, GDPR Art. 6(1)(e).";
export const FILES_BASIS_HINT = `${FILES_BASIS_EXAMPLE} Setting or changing it loosens the rules, so it asks for a reason.`;
export const PASTED_PAGE_NEED = "Pasted addresses need a legal basis for web pages, because this project holds identifiable data. Set one above; the social-media basis is not used for them.";

export function pageBasisBorrowed(cfg: Config): boolean {
  cfg = shaped(cfg);
  const bases = cfg.consent.defaultLegalBasis;
  return Array.isArray(cfg.captureMethods) && cfg.captureMethods.includes("browser_capture") && !!captureBasis(bases?.[WEB_LEGAL_CATEGORY]) && !captureBasis(bases?.[PAGE_LEGAL_CATEGORY]);
}

export const ENCRYPTION_LEVELS = ["required", "optional", "off"] as const;
export const LOCATION_LEVELS = ["strip", "coarsen", "keep"] as const;

export interface Config {
  profiles: Profile[];
  residency: { allowed: string[] };
  processing: Record<string, string[]>;
  identifiability: { containsIdentifiable: boolean; pseudonymizeFileNames: boolean; deidentifiedExportsOnly: boolean };
  consent: {
    requireStatus: boolean;
    requireLegalBasis: boolean;
    defaultLegalBasis?: Record<string, string>;
    instagramPictureComments?: boolean;
  };
  captureMethods: string[];
  acquireMethods: string[];
  retention: { rawDataDestroyAfter: string | null };
  audit: { enabled: boolean };
  encryption: { atRest: string };
  sharing: { locationMetadata: string };
  protocol: {
    number: string | null;
    approvedFrom: string | null;
    expires: string | null;
    platforms: string[];
    populations: string[];
    languages: string[];
    requireBeforeCapture: boolean;
  };
  dmp: { repository: string | null; formats: string[]; metadataStandard: string | null; embargoUntil: string | null };
  exceptions: Array<{ control: string; value: unknown; reason: string; by: string; at: string }>;
}

export const DEFAULTS: Config = {
  profiles: [],
  residency: { allowed: ["device", "removable"] },
  processing: {
    ocr: ["local"],
    image_proxy: ["local"],
    video_proxy: ["local"],
    metadata_lookup: ["crossref", "openalex", "openlibrary", "loc"],
    transcription: ["local"],
    translation: ["local"],
    agent: ["local"],
  },
  identifiability: { containsIdentifiable: true, pseudonymizeFileNames: true, deidentifiedExportsOnly: true },
  consent: { requireStatus: true, requireLegalBasis: true },
  captureMethods: ["manual_upload", "zotero_import", "refman_import", "calibre_import", "device_import"],
  acquireMethods: [...ACQUIRE_METHODS],
  retention: { rawDataDestroyAfter: null },
  audit: { enabled: true },
  encryption: { atRest: "required" },
  sharing: { locationMetadata: "coarsen" },
  protocol: { number: null, approvedFrom: null, expires: null, platforms: [], populations: [], languages: [], requireBeforeCapture: false },
  dmp: { repository: null, formats: [], metadataStandard: null, embargoUntil: null },
  exceptions: [],
};

/** Largest governance.yaml the service accepts (GOVERNANCE_MAX_BYTES); refused before parsing (R117 I7). */
export const GOVERNANCE_MAX_BYTES = 64 * 1024;
/** Aliases a governance file may expand (each can expand a whole subtree). */
const MAX_ALIASES = 10;

/** Profile rules that are not control values (mirrors vendorRequires / cloudFolderNeedsApproval in the profile YAMLs). */
export const PROFILE_VENDOR_RULES: Partial<Record<Profile, string>> = {
  hipaa: "every outside vendor needs a signed business associate agreement (BAA)",
  gdpr: "every outside vendor needs a data processing agreement (DPA)",
};
export const PROFILE_RESIDENCY_RULES: Partial<Record<Profile, string>> = {
  hipaa: "approved cloud-synced folders count only when at least one is listed under residency.approvedCloudFolders; public cloud is never allowed",
};

/** A control path and what a profile requires there. */
export interface Requirement {
  control: string;
  value: unknown;
  /** "present": the profile only needs a value filled in (Funder DMP). */
  kind: "minimum" | "present" | "not-public-cloud";
}

export const PROFILE_REQUIREMENTS: Record<Profile, Requirement[]> = {
  irb: [
    { control: "protocol.requireBeforeCapture", value: true, kind: "minimum" },
    { control: "identifiability.pseudonymizeFileNames", value: true, kind: "minimum" },
    { control: "audit.enabled", value: true, kind: "minimum" },
  ],
  gdpr: [
    { control: "consent.requireLegalBasis", value: true, kind: "minimum" },
    { control: "audit.enabled", value: true, kind: "minimum" },
  ],
  hipaa: [
    { control: "encryption.atRest", value: "required", kind: "minimum" },
    { control: "residency.allowed", value: ["device", "removable", "network", "own_server", "cloud_folder"], kind: "not-public-cloud" },
    { control: "audit.enabled", value: true, kind: "minimum" },
    { control: "sharing.locationMetadata", value: "strip", kind: "minimum" },
  ],
  dmp: [
    { control: "dmp.repository", value: null, kind: "present" },
    { control: "dmp.formats", value: null, kind: "present" },
    { control: "retention.rawDataDestroyAfter", value: null, kind: "present" },
  ],
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function merge(base: unknown, over: unknown): unknown {
  if (isObj(base) && isObj(over)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = v === undefined ? base[k] : merge(base[k], v);
    return out;
  }
  return over === undefined ? base : over;
}

export function getPath(o: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((c, k) => (isObj(c) ? c[k] : undefined), o);
}

/**
 * The rules as written, with defaults filled in. Throws on YAML that cannot be read. A default legal basis under the old
 * name for files counts as the new one while that is not there, as in the policy engine (core schema.ts, R57).
 */
export function readConfig(text: string): Config {
  if (new TextEncoder().encode(text).length > GOVERNANCE_MAX_BYTES) throw new Error("governance.yaml is larger than 64 KB");
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length) throw new Error(doc.errors[0]!.message.split("\n")[0]);
  const raw = doc.toJS({ maxAliasCount: MAX_ALIASES }) as unknown;
  if (raw !== null && raw !== undefined && !isObj(raw)) throw new Error("The top level of governance.yaml must be a mapping");
  const defaults = { ...DEFAULTS, consent: { ...DEFAULTS.consent } };
  const cfg = merge(defaults, raw ?? {}) as Config;
  const bases = getPath(cfg, "consent.defaultLegalBasis");
  if (isObj(bases) && Object.hasOwn(bases, OLD_FILES_LEGAL_CATEGORY)) {
    cfg.consent.defaultLegalBasis = { [FILES_LEGAL_CATEGORY]: bases[OLD_FILES_LEGAL_CATEGORY], ...bases } as Record<string, string>;
  }
  return cfg;
}

/**
 * FR-1170: the rules as the screen can show them. An empty or unusual line (`consent:` with nothing under it, a text where
 * a list belongs) is for the service to refuse and for the person to correct here, so it must not stop the screen: a
 * section that is none counts as not written, a list that is none as empty, a legal basis that is no text as not there,
 * a value that cannot be made into a text as empty. An empty yes/no rule counts as not written, as an empty section does
 * (FR-1187); with `emptyStays` it stays empty, and so does a section with nothing after its name: it holds each of its
 * lines empty. A section that is a text or a list counts as not written either way.
 */
function shaped(cfg: Config, emptyStays = false): Config {
  const out: Record<string, unknown> = { ...cfg };
  for (const [name, preset] of Object.entries(DEFAULTS)) {
    if (Array.isArray(preset)) {
      if (!Array.isArray(out[name])) out[name] = [];
    } else {
      // Each line named and set to null: one left out would read as no text at all below, not as an empty line.
      const empty = emptyStays && out[name] === null ? Object.fromEntries(Object.keys(preset).map((key) => [key, null])) : (preset as Record<string, unknown>);
      const section: Record<string, unknown> = { ...(isObj(out[name]) ? (out[name] as Record<string, unknown>) : empty) };
      for (const [key, value] of Object.entries(preset as Record<string, unknown>)) {
        if (Array.isArray(value)) {
          if (!Array.isArray(section[key])) section[key] = [];
        } else if (typeof value === "boolean" && section[key] === null && !emptyStays) section[key] = value;
        else if (asText(section[key]) === null) section[key] = null;
      }
      out[name] = section;
    }
  }
  const consent = out["consent"] as Record<string, unknown>;
  const bases = consent["defaultLegalBasis"];
  if (isObj(bases)) consent["defaultLegalBasis"] = Object.fromEntries(Object.entries(bases).filter(([, basis]) => typeof basis === "string"));
  else delete consent["defaultLegalBasis"];
  return out as unknown as Config;
}

/** `value` as a field shows it; null when it has no text (a mapping with a line named `toString`). */
function asText(value: unknown): string | null {
  try {
    return [value].join();
  } catch {
    return null;
  }
}

/** The words of a list field: what stands between its commas (a field of one line has no line breaks). */
const listWords = (text: string): string[] =>
  text
    .replace(/[\r\n]/g, "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** The words that stand for `entry` in a list field; none for what it cannot show: a mapping, a list, an empty entry. */
const entryWords = (entry: unknown): string[] => (entry === null || typeof entry === "object" ? [] : listWords(String(entry)));

/** A list as its field shows it. */
export const listText = (list: unknown[]): string =>
  list
    .filter((entry) => entryWords(entry).length)
    .map(String)
    .join(", ");

/**
 * FR-1187: `list` as the text `typed` in its field makes it; null when the words are those the field showed. An entry
 * whose words are still there stays the entry it is (a number, a name with a comma in it), and one that the field cannot
 * show stays behind the entry it stood behind. In a field emptied, only mappings and lists stay: an empty entry left alone
 * would count as a value (every platform refused, a required list taken for filled in).
 */
export function listTyped(list: unknown[], typed: string): unknown[] | null {
  const words = listWords(typed);
  const shown = list.map(entryWords);
  if (words.join() === shown.flat().join()) return null;
  if (!words.length) return list.filter((entry) => typeof entry === "object" && entry !== null);
  /** The entries shown and not yet found in the text, those of more words first. */
  const left = shown.flatMap((w, i) => (w.length ? [i] : [])).sort((a, b) => shown[b]!.length - shown[a]!.length);
  /** The new list, each entry with its place in `list` (-1: typed). */
  const next: Array<{ was: number; entry: unknown }> = [];
  for (let at = 0; at < words.length; ) {
    const k = left.findIndex((i) => shown[i]!.every((word, n) => word === words[at + n]));
    const was = k < 0 ? -1 : left.splice(k, 1)[0]!;
    next.push({ was, entry: was < 0 ? words[at] : list[was] });
    at += was < 0 ? 1 : shown[was]!.length;
  }
  list.forEach((entry, i) => {
    if (shown[i]!.length) return;
    const before = Math.max(...next.map(({ was }) => (was < i ? was : -1)), -1);
    next.splice(before < 0 ? 0 : next.findIndex(({ was }) => was === before) + 1, 0, { was: i, entry });
  });
  return next.map(({ entry }) => entry);
}

/** What `table` holds for a profile the rules name, which can be any word or no word at all (`profiles: [__proto__]`). */
export const forProfile = <T>(table: Partial<Record<Profile, T>>, profile: unknown): T | undefined =>
  typeof profile === "string" && Object.hasOwn(table, profile) ? table[profile as Profile] : undefined;

/** `readConfig`, as the screen can show it (`shaped`). */
export const readRules = (text: string): Config => shaped(readConfig(text));

/** `readRules` to turn a profile on from: an empty section, yes/no rule or level is not taken for its default, so the profile fills it in (FR-1187). */
export const readForProfile = (text: string): Config => shaped(readConfig(text), true);

/** Profiles (selected) that require something of `control`. */
export function requiredBy(cfg: Config, control: string): Array<{ profile: Profile; req: Requirement }> {
  return cfg.profiles.flatMap((profile) => (forProfile(PROFILE_REQUIREMENTS, profile) ?? []).filter((r) => r.control === control).map((req) => ({ profile, req })));
}

/** Whether `list` has `entry`; a mapping or a list in it is the same entry when it reads the same (FR-1187). */
function among(list: unknown[], entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return list.includes(entry);
  try {
    const text = JSON.stringify(entry);
    return list.some((x) => JSON.stringify(x) === text);
  } catch {
    return false; // it holds itself
  }
}

const rank = (order: readonly string[], v: unknown) => order.indexOf(v as string); // lower index = stricter

/** Whether `next` is looser than `prev` for this control (direction per control, R98). */
export function isLooser(control: string, prev: unknown, next: unknown): boolean {
  if (control === "encryption.atRest") return rank(ENCRYPTION_LEVELS, next) > rank(ENCRYPTION_LEVELS, prev);
  if (control === "sharing.locationMetadata") return rank(LOCATION_LEVELS, next) > rank(LOCATION_LEVELS, prev);
  if (control === "retention.rawDataDestroyAfter" || control === "protocol.expires") {
    if (next === null || next === "") return prev !== null && prev !== "";
    return prev !== null && prev !== "" && String(next) > String(prev);
  }
  if (control === "protocol.approvedFrom") {
    if (next === null || next === "") return prev !== null && prev !== "";
    return prev !== null && prev !== "" && String(next) < String(prev);
  }
  if (control === "protocol.platforms") {
    const a = (prev as string[]) ?? [];
    const b = (next as string[]) ?? [];
    return (a.length > 0 && b.length === 0) || b.some((x) => !among(a, x));
  }
  if (control === "consent.instagramPictureComments") return prev !== true && next === true;
  // A new or changed default legal basis lets captures through without one being stated (core merge.ts).
  if (control.startsWith("consent.defaultLegalBasis.")) return typeof next === "string" && next.trim() !== "" && next !== prev;
  if (Array.isArray(prev) || Array.isArray(next)) {
    // residency.allowed, processing.*: allowing more is looser.
    const a = (prev as string[]) ?? [];
    return ((next as string[]) ?? []).some((x) => !among(a, x));
  }
  if (typeof prev === "boolean" || typeof next === "boolean") return prev === true && next !== true;
  return false;
}

/** Whether `value` asks for less than a profile requires (the profile's label), else null. */
export function belowProfile(cfg: Config, control: string, value: unknown): Profile | null {
  for (const { profile, req } of requiredBy(cfg, control)) {
    if (req.kind === "present" && (value === null || value === "" || (Array.isArray(value) && !value.length))) return profile;
    if (req.kind === "not-public-cloud" && Array.isArray(value) && value.includes("cloud")) return profile;
    if (req.kind === "minimum" && isLooser(control, req.value, value)) return profile;
  }
  return null;
}

/** The value a profile requirement forces when a profile is turned on: the requirement where `current` asks for less or is an empty line (FR-1187), else `current`. */
export function tightened(control: string, current: unknown, req: Requirement): unknown {
  if (req.kind === "not-public-cloud") return Array.isArray(current) ? current.filter((x) => x !== "cloud") : current;
  if (req.kind === "present") return current;
  return current === null || isLooser(control, req.value, current) ? req.value : current;
}

/**
 * The edits that turn `profile` on (R119: one edit): the profile listed, and each control it
 * requires raised to the requirement where the rules ask for less. The governance screen and the
 * new-project dialog both write a profile this way.
 */
export function profileOnEntries(cfg: Config, profile: Profile): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [["profiles", [...new Set([...cfg.profiles, profile])]]];
  for (const req of PROFILE_REQUIREMENTS[profile]) {
    const before = getPath(cfg, req.control);
    const after = tightened(req.control, before, req);
    if (JSON.stringify(after) !== JSON.stringify(before)) entries.push([req.control, after]);
  }
  return entries;
}

/** An exception already approving exactly this value. */
export function hasException(cfg: Config, control: string, value: unknown): boolean {
  return shaped(cfg).exceptions.some((e) => isObj(e) && e.control === control && JSON.stringify(e.value) === JSON.stringify(value));
}

/**
 * The parser gives comment lines below an empty line ("consent:") to that line, also when they stand further out and so
 * belong to what follows. They go back there: written out, the file would show them inside the empty section.
 */
function placeComments(doc: Document, text: string): void {
  const column = (node: unknown) => (isNode(node) && node.range ? node.range[0] - (text.lastIndexOf("\n", node.range[0] - 1) + 1) : Infinity);
  visit(doc, {
    Pair(_, pair, path) {
      const empty = pair.value;
      if (!isScalar(empty) || empty.value !== null || !empty.comment || !empty.range) return;
      const lines = text.slice(empty.range[1], empty.range[2]).split(/\r?\n/);
      const from = lines.findIndex((line, i) => i > 0 && /^\s*#/.test(line) && line.indexOf("#") <= column(pair.key));
      if (from < 0) return;
      const at = lines[from]!.indexOf("#");
      const way = [...path, pair];
      const nextIn = (k: number) => (way[k] as { items: unknown[] }).items[(way[k] as { items: unknown[] }).items.indexOf(way[k + 1]) + 1];
      // The innermost list or mapping that goes on below the lines, or that they stand in.
      const i = way.map((part, k) => isCollection(part) && !part.flow && (nextIn(k) !== undefined || column(isMap(part) ? part.items[0]?.key : part) <= at)).lastIndexOf(true);
      const around = way[i];
      if (!isCollection(around)) return;
      const words = (some: string[]) => some.flatMap((line) => /#(.*)$/.exec(line)?.[1] ?? []).join("\n");
      const moved = words(lines.slice(from));
      const next = nextIn(i);
      const node = isPair(next) ? next.key : next;
      empty.comment = words(lines.slice(0, from)) || null;
      if (isNode(node) && node.range) {
        const blank = (part: string) => /\n[ \t]*\r?\n/.test(part);
        const after = text.slice(empty.range[2] - (lines.at(-1)!.trim() ? 0 : 1), node.range[0]);
        const gap = blank(`\n${after.replace(/^\r?\n/, "")}`.split("#")[0]!);
        node.commentBefore = [moved + (gap ? "\n" : ""), ...(node.commentBefore ? [node.commentBefore] : [])].join("\n");
        node.spaceBefore = from > 1 && !lines[from - 1]!.trim();
      } else around.comment = [moved, ...(around.comment ? [around.comment] : [])].join("\n");
    },
  });
}

/** The YAML text as a document to edit, its top level a mapping. */
export function opened(text: string): Document {
  if (new TextEncoder().encode(text).length > GOVERNANCE_MAX_BYTES) throw new Error("governance.yaml is larger than 64 KB");
  const doc = parseDocument(text, { uniqueKeys: true }) as Document;
  if (doc.errors.length) throw new Error(doc.errors[0]!.message.split("\n")[0]);
  doc.toJS({ maxAliasCount: MAX_ALIASES }); // throws on alias expansion beyond the limit
  if (!isMap(doc.contents)) doc.contents = doc.createNode({}) as never;
  placeComments(doc, text);
  return doc;
}

/** A whole number as YAML 1.2 writes it: decimal, hexadecimal or octal. */
const WHOLE = /^(?:[-+]?[0-9]+|0x[0-9a-fA-F]+|0o[0-7]+)$/;

/**
 * The document as text. A whole number beyond 2^53 is written as it stands in the file, not rounded (FR-1187): for the
 * time of writing it has its exact value, and the document is left as it was, so that what reads it compares numbers.
 */
export function written(doc: Document): string {
  const exact: Array<[Scalar, unknown]> = [];
  // A file that says it is YAML 1.1 reads a leading nought as octal, which the exact reading below does not.
  const octal = doc.schema.name === "yaml-1.1" ? /^[-+]?0[0-7]+$/ : null;
  visit(doc, {
    Scalar(_, part) {
      const { value, source } = part;
      if (typeof value !== "number" || Number.isSafeInteger(value) || typeof source !== "string" || !WHOLE.test(source) || octal?.test(source)) return;
      let whole: bigint;
      try {
        whole = BigInt(source);
      } catch {
        return;
      }
      if (Number(whole) !== value) return; // changed since it was read: the new value is written
      exact.push([part, value]);
      part.value = whole;
    },
  });
  try {
    return String(doc);
  } finally {
    for (const [part, was] of exact) part.value = was;
  }
}

/** `node`, with the comments of what it takes the place of. */
const instead = <T extends Node>(was: unknown, node: T): T => (isNode(was) ? Object.assign(node, { commentBefore: was.commentBefore, comment: was.comment }) : node);

/** Whether more than one line of the file has the anchor `name`: an alias then means the last one before it. */
function usedTwice(doc: Document, name: string): boolean {
  let times = 0;
  visit(doc, { Value: (_, part) => void (part.anchor === name && times++) });
  return times > 1;
}

/**
 * What `alias` points to, written out in its place. An alias within it stays one, unless its anchor is used twice in the
 * file and could mean another line here: that is written out too, but not where it points to what it stands in (`within`).
 */
function writtenOut(doc: Document, alias: Alias, value: Node, within: Node[] = [value]): Node {
  const inner: Alias[] = [];
  visit(value, { Alias: (_, part) => void inner.push(part) });
  const copy = value.clone() as Node;
  visit(copy, {
    Value: (_, part) => void delete part.anchor,
    Alias(key, part, path) {
      const target = inner.shift()?.resolve(doc);
      if (!target || within.includes(target) || !usedTwice(doc, part.source)) return undefined;
      const out = writtenOut(doc, part, target, [...within, target]);
      const parent = path.at(-1);
      if (isPair(parent)) parent[key as "key" | "value"] = out;
      else if (isCollection(parent)) parent.items[key as number] = out;
      return visit.SKIP;
    },
  });
  return Object.assign(instead(alias, copy), { spaceBefore: alias.spaceBefore });
}

/**
 * The line of `map` named `name`. A name that is an alias is written out, so that the line is found by it. A name that
 * stands there twice (once as an alias) is an error: which of the two lines counts is not for the screen to say.
 */
function lineNamed(doc: Document, map: YAMLMap, name: string): Pair | undefined {
  const named = map.items.filter(({ key }) => {
    const node = isAlias(key) ? key.resolve(doc) : key;
    return isScalar(node) && node.value === name;
  });
  if (named.length > 1) throw new Error(`${name} is there twice`);
  const [pair] = named;
  const word = isAlias(pair?.key) ? pair.key.resolve(doc) : undefined;
  if (pair && word) pair.key = writtenOut(doc, pair.key as Alias, word);
  return pair;
}

/**
 * Before `parts` are replaced or taken out, and `holders` (the sections around them) changed: every line that points to one
 * of them (a YAML alias) gets it written out as it is now. Without its anchor the file could not be written, and a section
 * that another line repeats would change there too.
 */
function releaseAliases(doc: Document, parts: unknown[], holders: Node[] = []): void {
  const going = new Set<unknown>();
  for (const node of parts) {
    if (!isNode(node)) continue;
    visit(node, {
      Node(_, part, path) {
        going.add(part);
        const value = isAlias(part) ? part.resolve(doc) : undefined;
        if (value && path.includes(value)) going.delete(value); // it holds itself, so it has no end to write out
      },
    });
  }
  const shared = new Set<unknown>(holders);
  for (const holder of holders) visit(holder, { Alias: (_, alias) => void (alias.resolve(doc) === holder && shared.delete(holder)) }); // the same
  visit(doc, {
    Alias(_, alias, path) {
      const value = going.has(alias) ? undefined : alias.resolve(doc);
      if (!value || !(going.has(value) || (shared.has(value) && !path.includes(value)))) return undefined;
      return writtenOut(doc, alias, value); // visited next, so an alias inside it is written out too
    },
  });
}

/**
 * FR-1170: makes the line `path` one that can be changed without touching any other, and returns what stands there. A
 * section on the way that is an alias gets its own copy; `releaseAliases` keeps the lines that point here. To `set` or
 * `add`, an empty section on the way ("consent:") becomes a mapping, and one that holds a text or a list is an error: it
 * is not written over. To `add` or `look`, a list or mapping standing there is itself kept.
 */
export function ownLine(doc: Document, path: string[], to: "set" | "add" | "look" | "remove"): unknown {
  const holders: Node[] = [];
  let at: unknown = doc.contents;
  let key: unknown;
  for (const name of path) {
    if (!isMap(at)) break;
    holders.push(at);
    const pair = lineNamed(doc, at, name);
    const value = pair && isAlias(pair.value) ? pair.value.resolve(doc) : undefined;
    if (pair && value) pair.value = writtenOut(doc, pair.value as Alias, value);
    key = pair?.key;
    at = pair?.value ?? undefined;
    if (!pair) break;
  }
  const whole = holders.length === path.length;
  const writes = to === "set" || to === "add";
  if (!whole) {
    if (!writes) return undefined;
    if (at !== undefined && !(isScalar(at) && at.value === null)) throw new Error(`${path.slice(0, holders.length).join(".")} is not a mapping`);
  }
  if (whole && isCollection(at) && (to === "add" || to === "look")) releaseAliases(doc, [], [...holders, at]);
  else releaseAliases(doc, to === "remove" ? [key, at] : [at], holders);
  if (!whole && isNode(at)) doc.setIn(path.slice(0, holders.length), instead(at, doc.createNode({}) as Node));
  return whole ? at : undefined;
}

/**
 * An error when `was` is something the field for `value` does not show as it is (a text or a mapping where a list belongs,
 * a list or a mapping where a single value belongs): it is not written over unseen. A number at a default legal basis is a
 * single value: the text typed there takes its place, with a reason (FR-845).
 */
function refuseUnseen(was: unknown, value: unknown, path: string[]): void {
  if (was === undefined || (isScalar(was) && was.value === null)) return;
  if (Array.isArray(value) ? !isSeq(was) : !isScalar(was)) throw new Error(`${path.join(".")} holds something else`);
}

/** Whether `node`, an entry of a list, reads as `entry`. */
function readsAs(doc: Document, node: unknown, entry: unknown): boolean {
  const part = isAlias(node) ? node.resolve(doc) : node;
  const value: unknown = isCollection(part) ? part.toJS(doc) : isScalar(part) ? part.value : undefined;
  // Two readings of a mapping, a list or a value of a type of its own (`!!binary`) are never the same object.
  return typeof value === "object" && value !== null ? JSON.stringify(value) === JSON.stringify(entry) : value === entry;
}

/**
 * Sets `path` to `value`, with the comments of its line; in a list, the entries that stay keep theirs. An alias to a text
 * is written out there; one to what a list field cannot show (a mapping) stays as it is (FR-1187).
 */
export function setLine(doc: Document, path: string[], value: unknown): void {
  const was = ownLine(doc, path, "set");
  refuseUnseen(was, value, path);
  if (!Array.isArray(value) || !isSeq(was)) return doc.setIn(path, instead(was, doc.createNode(value) as Node));
  const rest = was.items.map((_, i) => i);
  /** The place each entry had in the list (-1: none). */
  const places = value.map((entry) => {
    const k = rest.findIndex((i) => readsAs(doc, was.items[i], entry));
    return k < 0 ? -1 : rest.splice(k, 1)[0]!;
  });
  releaseAliases(doc, rest.map((i) => was.items[i])); // an entry that stays may point to one that goes
  const targets = new Map<Alias, Node | undefined>();
  visit(was, { Alias: (_, alias) => void targets.set(alias, alias.resolve(doc)) });
  was.items = places.map((i, n) => {
    const kept = i < 0 ? undefined : was.items[i];
    return i < 0 || (isAlias(kept) && entryWords(value[n]).length) ? instead(kept, doc.createNode(value[n]) as Node) : kept;
  });
  // In the new order an alias can stand before what it points to, or mean another line: that one is written out.
  visit(was, {
    Alias(_, alias) {
      const target = targets.get(alias);
      return target && alias.resolve(doc) !== target ? writtenOut(doc, alias, target) : undefined;
    },
  });
}

/**
 * Sets each path to its value in the YAML text with one parse (R119), keeping comments and layout
 * elsewhere. The size limit is checked before parsing; the alias limit when the document is read.
 */
export function setManyIn(text: string, entries: Array<[string, unknown]>): string {
  const doc = opened(text);
  for (const [path, value] of entries) setLine(doc, path.split("."), value);
  return written(doc);
}

/** Evaluate just the basis rule. Other fields in the raw editor may still be incomplete. */
function pastedBasisRequired(cfg: Config): boolean {
  if (cfg.consent.requireLegalBasis) return true;
  const profiles = PartialGovernanceSchema.shape.profiles.safeParse(cfg.profiles);
  const exceptions = PartialGovernanceSchema.shape.exceptions.safeParse(cfg.exceptions);
  return effectivePolicy({
    ...DEFAULT_GOVERNANCE,
    profiles: profiles.data ?? [],
    exceptions: exceptions.success ? cfg.exceptions : [],
    consent: { ...DEFAULT_GOVERNANCE.consent, requireLegalBasis: false },
  }).policy.consent.requireLegalBasis;
}

/**
 * What else a capture from the web needs before it will run under these rules (R41, and the
 * engine's capture rule), in plain sentences; empty when nothing else is needed. `today` is YYYY-MM-DD.
 */
export function captureNeeds(cfg: Config, today: string): string[] {
  cfg = shaped(cfg);
  const out: string[] = [];
  const bases = cfg.consent.defaultLegalBasis;
  const missingPageBasis = cfg.identifiability.containsIdentifiable && !captureBasis(bases?.[PAGE_LEGAL_CATEGORY]);
  if (missingPageBasis && Array.isArray(cfg.captureMethods) && cfg.captureMethods.includes("page_fetch") && pastedBasisRequired(cfg)) out.push(PASTED_PAGE_NEED);
  if (missingPageBasis && cfg.consent.requireLegalBasis && !captureBasis(bases?.[WEB_LEGAL_CATEGORY])) {
    out.push(
      "A legal basis, because this project holds identifiable data and its rules require one. The Capture screen asks for it with each capture; the browser extension cannot, so its captures are refused until a default legal basis is set below.",
    );
  }
  if (cfg.protocol.requireBeforeCapture && !cfg.protocol.number) out.push("A protocol number in the protocol record below: these rules refuse every capture until there is one.");
  if (cfg.protocol.platforms.length > 0) out.push("A link from one of the platforms the protocol approves (Platforms, in the protocol record below): links from other platforms are refused.");
  const day = (d: unknown) => (typeof d === "string" && d ? d.slice(0, 10) : null);
  const from = day(cfg.protocol.approvedFrom);
  const until = day(cfg.protocol.expires);
  if (from && today < from) out.push(`The protocol's approval to start, on ${from}: captures are refused until then.`);
  if (until && today > until) out.push(`A renewed protocol approval: it expired on ${until}, and captures are refused until it is renewed.`);
  return out;
}

/** Removes `path` from the YAML text (letter for letter the same when it is not there), keeping comments and layout elsewhere. */
export function removeIn(text: string, path: string): string {
  const doc = opened(text);
  ownLine(doc, path.split("."), "remove");
  if (!doc.hasIn(path.split("."))) return text;
  doc.deleteIn(path.split("."));
  return written(doc);
}

/** Sets `path` to `value` in the YAML text, keeping comments and layout elsewhere. */
export function setIn(text: string, path: string, value: unknown): string {
  return setManyIn(text, [[path, value]]);
}

/**
 * FR-845: writes the default legal basis for files a person adds themselves, or takes it out (null), in one edit with the
 * line under the old name: left there, it would keep its note on the screen, or come back into use. Alone, that line is
 * renamed where it stands. A changed text keeps the comments at its line; a line taken out takes its own along. Every
 * other line stays, and with nothing to take out the file stays letter for letter. A line that points to a name or
 * value replaced or taken out here (a YAML alias) gets it written out: without its anchor the file could not be written.
 * A list or a mapping under either name, which the field does not show, is not written over (FR-1187).
 */
export function writeFilesBasis(text: string, basis: string | null): string {
  const doc = opened(text);
  const path = FILES_BASIS_PATH.split(".");
  const section = path.slice(0, -1);
  const bases = ownLine(doc, section, basis === null ? "look" : "add");
  const line = (name: string) => (isMap(bases) ? lineNamed(doc, bases, name) : undefined);
  const now = line(FILES_LEGAL_CATEGORY);
  const old = line(OLD_FILES_LEGAL_CATEGORY);
  for (const pair of basis === null ? [now && old] : [now, old]) refuseUnseen(isAlias(pair?.value) ? pair.value.resolve(doc) : (pair?.value ?? undefined), basis, path);
  releaseAliases(doc, [basis === null ? now?.key : null, now?.value, old?.key, old?.value, isScalar(bases) ? bases : null]);
  if (basis === null) {
    if (!now && !old) return text;
    for (const name of [FILES_LEGAL_CATEGORY, OLD_FILES_LEGAL_CATEGORY]) doc.deleteIn([...section, name]);
    return written(doc);
  }
  if (now && old) doc.deleteIn([...section, OLD_FILES_LEGAL_CATEGORY]);
  else if (old) (old.key as Scalar).value = FILES_LEGAL_CATEGORY;
  else if (isScalar(bases) && bases.value === null) doc.setIn(section, instead(bases, doc.createNode({}) as Node)); // "defaultLegalBasis:" not filled in
  doc.setIn(path, instead((now ?? old)?.value, doc.createNode(basis) as Node));
  return written(doc);
}

/** Off means absent for older readers. Return null if the permission cannot be edited independently. */
export function editPictureComments(text: string, enabled: boolean): string | null {
  try {
    if (new TextEncoder().encode(text).length > GOVERNANCE_MAX_BYTES) return null;
    const doc = parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length || (doc.contents && !isMap(doc.contents))) return null;
    doc.toJS({ maxAliasCount: MAX_ALIASES });
    placeComments(doc, text);
    const consent = doc.get("consent", true);
    if (!isMap(consent) && (consent !== undefined || doc.has("consent"))) return null;
    // Anchored maps may be shared. Alias and merge keys can hide the permission from direct lookup.
    for (const map of [doc.contents, consent]) {
      if (map?.anchor || map?.items.some(({ key }) => !isScalar(key) || typeof key.value !== "string" || key.value === "<<")) return null;
    }

    const field = "instagramPictureComments";
    const pair = consent?.items.find(({ key }) => isScalar(key) && key.value === field);
    if (consent && pair) {
      const { key, value } = pair;
      if (!isScalar(key) || key.anchor || !isScalar(value) || value.anchor || typeof value.value !== "boolean") return null;
      if (enabled) value.value = true; // Keep the scalar's inline comment.
      else {
        const notes = [key.commentBefore, key.comment, value.commentBefore, value.comment, consent.comment];
        consent.comment = notes.filter(Boolean).join("\n");
        consent.delete(field);
      }
    } else if (enabled) doc.setIn(["consent", field], true);
    else return text;

    const result = written(doc);
    return readConfig(result).consent.instagramPictureComments === (enabled ? true : undefined) ? result : null;
  } catch {
    return null;
  }
}

/** Appends an exception (spec 6.2: a recorded justification for loosening a profile requirement). */
export function addException(text: string, e: Config["exceptions"][number]): string {
  const doc = opened(text);
  const list = ownLine(doc, ["exceptions"], "add");
  if (isSeq(list)) {
    if (!list.items.length) list.flow = false; // "exceptions: []"
    list.add(doc.createNode(e));
  } else if (list === undefined || (isScalar(list) && list.value === null)) doc.setIn(["exceptions"], instead(list, doc.createNode([e]) as Node));
  else throw new Error("exceptions is not a list");
  return written(doc);
}

/** Now, in the form governance.yaml wants for exceptions (UTC, seconds). */
export const nowUtc = (d = new Date()) => `${d.toISOString().slice(0, 19)}Z`;
