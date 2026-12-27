/**
 * Zotero RDF export for Bulk Import (spec 5.4; Task 24, R65). Provenance `zotero_import` (R66).
 *
 * Safety: the file is first checked by a linear scan that refuses any document type or entity
 * declaration (`<!DOCTYPE`, `<!ENTITY`: no entity expansion, no external entities, no "billion
 * laughs"), and anything that is not plainly well-formed markup — an unclosed tag, comment, CDATA
 * section or attribute value, "<" inside an attribute value, nesting deeper than 256 elements or
 * more than 256 attributes on one element. Only then is it parsed with @xmldom/xmldom (whose
 * own scanner is quadratic on some malformed input, e.g. a long run of "<"), with every parser
 * error treated as fatal.
 *
 * Mapping: `bib:Article`, `bib:Book`, `bib:BookSection` (and any other top-level node that carries a
 * `z:itemType` other than attachment/note) become items; their `link:link` references to
 * `z:Attachment` nodes give the files (the attachment's `z:path`, in exports of an earlier Zotero its
 * `rdf:resource`, relative to the export file); `dc:subject` (plain or `z:AutomaticTag`) become tags; membership of `z:Collection` nodes
 * (nested through `dcterms:hasPart`) becomes `folderPath` (the first collection in document order
 * when an item is in several). A `z:Attachment` that no item links to is an item of its own.
 * What a work is in (`dcterms:isPartOf`) gives its container, volume, issue and series (partOf); every list of
 * people is read, with the role the import from Zotero's folder gives them (creatorsOf). Child notes
 * (`bib:Memo`) are not read. Element names and namespaces: Zotero's own export program (Zotero_RDF.js).
 * Citation keys come from `z:citationKey` or a "Citation Key: …" line in `dc:description` (Better
 * BibTeX keeps them in Zotero's Extra field).
 */
import { createHash } from "node:crypto";
import { DOMParser, type Element } from "@xmldom/xmldom";
import { biblioOf, type Creator, type SourceType } from "@ao/core";
import type { ImportSourceAdapter } from "./bulk/scan.js";
import {
  ExportUnreadable,
  MAX_EXPORT_RECORDS,
  REFMAN_REASONS,
  doiOf,
  exportAdapter,
  isbnsOf,
  issnOf,
  recordItem,
  linkFromPath,
  tagList,
  text,
  type RecordFields,
} from "./refman.js";
import { CREATOR_ROLES, ownValue } from "./zotero-common.js";

const NS = {
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  z: "http://www.zotero.org/namespaces/export#",
  dc: "http://purl.org/dc/elements/1.1/",
  dcterms: "http://purl.org/dc/terms/",
  bib: "http://purl.org/net/biblio#",
  foaf: "http://xmlns.com/foaf/0.1/",
  link: "http://purl.org/rss/1.0/modules/link/",
  prism: "http://prismstandard.org/namespaces/1.2/basic/",
  vcard: "http://nwalsh.com/rdf/vCard#",
} as const;

export const RDF_REASONS = {
  /** R71: a library too large for an RDF export can be imported straight from Zotero's data folder (Task 25). */
  tooMany: "This export has too many references for one import; split it into smaller files, or import directly from Zotero.",
  declaration: "The export file contains a document type or entity declaration, which is not allowed for safety, so nothing was imported from it.",
} as const;

const MAX_DEPTH = 256;
const MAX_ATTRS = 256;
/**
 * Before a DOM is built (R70): top-level nodes ≤ MAX_EXPORT_RECORDS and elements in all ≤ 500,000
 * (an xmldom element with its text costs about 1 KB, so this keeps a parse within a few hundred MB).
 */
const MAX_ELEMENTS = 500_000;
const MAX_COLLECTION_DEPTH = 64;
const CALL_NUMBERS = new Set(["LCC", "DDC", "UDC"]);
const MAX_ABOUT_KEY = 256;

/** An rdf:about as an item key: longer than 256 characters → `about-<sha256>` (keys stay short). */
const keyOfAbout = (about: string) => (about.length > MAX_ABOUT_KEY ? `about-${createHash("sha256").update(about).digest("hex")}` : about);

const isNameStart = (c: string | undefined) => !!c && (/[A-Za-z_:]/u.test(c) || c.charCodeAt(0) > 0x7f);
const isNameChar = (c: string | undefined) => !!c && (/[A-Za-z0-9_.:-]/u.test(c) || c.charCodeAt(0) > 0x7f);
const isWs = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";

/**
 * Linear well-formedness pre-check: undefined when the text may be handed to the XML parser, else
 * the plain reason it is refused. Every step moves forward; nothing is scanned twice.
 */
export function prescanXml(src: string): string | undefined {
  const bad = REFMAN_REASONS.unreadable;
  if (/<!\s*(?:doctype|entity)/iu.test(src)) return RDF_REASONS.declaration;
  let i = 0;
  let depth = 0;
  let elements = 0;
  let top = 0;
  const n = src.length;
  for (;;) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    const c = src[lt + 1];
    if (c === "!") {
      if (src.startsWith("<!--", lt)) {
        const e = src.indexOf("-->", lt + 4);
        if (e < 0) return bad;
        i = e + 3;
        continue;
      }
      if (src.startsWith("<![CDATA[", lt)) {
        const e = src.indexOf("]]>", lt + 9);
        if (e < 0) return bad;
        i = e + 3;
        continue;
      }
      const word = src.slice(lt + 2, lt + 9).toUpperCase();
      return word.startsWith("DOCTYPE") || word.startsWith("ENTITY") ? RDF_REASONS.declaration : bad;
    }
    if (c === "?") {
      const e = src.indexOf("?>", lt + 2);
      if (e < 0) return bad;
      i = e + 2;
      continue;
    }
    let j = lt + 1;
    const end = c === "/";
    if (end) j++;
    if (!isNameStart(src[j])) return bad;
    while (j < n && isNameChar(src[j])) j++;
    let attrs = 0;
    let self = false;
    for (;;) {
      while (isWs(src[j])) j++;
      const d = src[j];
      if (d === ">") {
        j++;
        break;
      }
      if (d === "/" && !end && src[j + 1] === ">") {
        self = true;
        j += 2;
        break;
      }
      if (end || !isNameStart(d)) return bad;
      while (j < n && isNameChar(src[j])) j++;
      while (isWs(src[j])) j++;
      if (src[j] !== "=") return bad;
      j++;
      while (isWs(src[j])) j++;
      const q = src[j];
      if (q !== '"' && q !== "'") return bad;
      j++;
      while (j < n && src[j] !== q) {
        if (src[j] === "<") return bad;
        j++;
      }
      if (j >= n) return bad;
      j++;
      if (++attrs > MAX_ATTRS) return bad;
    }
    if (!end) {
      if (++elements > MAX_ELEMENTS || (depth === 1 && ++top > MAX_EXPORT_RECORDS)) return REFMAN_REASONS.tooMany;
    }
    if (end) depth--;
    else if (!self && ++depth > MAX_DEPTH) return bad;
    if (depth < 0) return bad;
    i = j;
  }
  return undefined;
}

/** The parsed document's root element, or ExportUnreadable. */
export function parseRdf(src: string): Element {
  const refused = prescanXml(src);
  if (refused) throw new ExportUnreadable(refused);
  let doc;
  try {
    doc = new DOMParser({
      onError: (level: string) => {
        if (level !== "warning") throw new ExportUnreadable(REFMAN_REASONS.unreadable);
      },
    }).parseFromString(src, "text/xml");
  } catch {
    throw new ExportUnreadable(REFMAN_REASONS.unreadable);
  }
  const root = doc.documentElement;
  if (!root || root.namespaceURI !== NS.rdf || root.localName !== "RDF") throw new ExportUnreadable(REFMAN_REASONS.unreadable);
  return root;
}

const is = (e: Element, ns: string, local: string) => e.namespaceURI === ns && e.localName === local;

function* children(e: Element, ns?: string, local?: string): Generator<Element> {
  for (let c = e.firstChild; c; c = c.nextSibling) {
    if (c.nodeType !== 1) continue;
    const el = c as Element;
    if (ns === undefined || (local !== undefined ? is(el, ns, local) : el.namespaceURI === ns)) yield el;
  }
}
const child = (e: Element, ns: string, local: string) => children(e, ns, local).next().value as Element | undefined;
const content = (e: Element | undefined) => (e ? text(e.textContent ?? "") : "");
const childText = (e: Element, ns: string, local: string) => content(child(e, ns, local));
const resourceOf = (e: Element) => e.getAttributeNS(NS.rdf, "resource") ?? "";
const aboutOf = (e: Element) => e.getAttributeNS(NS.rdf, "about") ?? "";

const ITEM_TYPES: Record<string, SourceType> = {
  journalArticle: "article-journal", magazineArticle: "article-journal", newspaperArticle: "article-journal",
  conferencePaper: "article-journal", book: "book", bookSection: "chapter", encyclopediaArticle: "chapter",
  dictionaryEntry: "chapter", thesis: "thesis", report: "report", webpage: "webpage", blogPost: "webpage",
  forumPost: "social-post", preprint: "preprint", manuscript: "manuscript", presentation: "presentation",
  dataset: "dataset", interview: "interview", videoRecording: "video", film: "video", tvBroadcast: "video",
  audioRecording: "audio", podcast: "audio", radioBroadcast: "audio", artwork: "image", map: "image",
  document: "other", letter: "manuscript",
};
const ELEMENT_TYPES: Record<string, SourceType> = { Article: "article-journal", Book: "book", BookSection: "chapter" };

/** People by role, in this order; within a role as the file has them. */
const ROLE_ORDER: Array<Creator["role"]> = ["author", "editor", "translator", "contributor", "interviewer", "interviewee"];
/** The lists of people that were read before FR-1043, in the order they were read. */
const FORMER_LISTS = ["authors", "editors", "translators", "contributors", "interviewers", "interviewees"];
const MAX_CREATORS = 1000;

/**
 * Every list of people of an item (FR-1043): Zotero writes one for each kind, named after it ("bib:authors", "z:directors",
 * "z:bookAuthors"). `formerFamily`: the first one's family name as it was read before, where that is another one now.
 */
function creatorsOf(item: Element, itemType: string): { creators: Creator[]; formerFamily?: string } {
  const found: Array<{ c: Creator; list: string }> = [];
  for (const list of children(item)) {
    const local = list.localName ?? "";
    if ((list.namespaceURI !== NS.bib && list.namespaceURI !== NS.z) || !local.endsWith("s")) continue;
    const kind = local.slice(0, -1);
    // As in recordFields: "contributor" is the one role a hearing has, there it is the author.
    const role = itemType === "hearing" && kind === "contributor" ? "author" : (ownValue(CREATOR_ROLES, kind) ?? "contributor");
    for (const seq of children(list, NS.rdf, "Seq")) {
      for (const li of children(seq, NS.rdf, "li")) {
        for (const p of children(li)) {
          if (found.length >= MAX_CREATORS) break;
          const family = childText(p, NS.foaf, "surname") || childText(p, NS.foaf, "family_name");
          const given = childText(p, NS.foaf, "givenName") || childText(p, NS.foaf, "givenname");
          const name = childText(p, NS.foaf, "name");
          if (family) found.push({ c: given ? { family, given, role } : { family, role }, list: local });
          else if (name || given) found.push({ c: { literal: name || given, role }, list: local });
        }
      }
    }
  }
  const familyOf = (c: Creator | undefined) => c?.family ?? c?.literal;
  const creators = ROLE_ORDER.flatMap((role) => found.filter((x) => x.c.role === role).map((x) => x.c));
  const former = familyOf(FORMER_LISTS.flatMap((l) => found.find((x) => x.list === l) ?? [])[0]?.c);
  return { creators, ...(former && former !== familyOf(creators[0]) ? { formerFamily: former } : {}) };
}

/** "DOI 10…", "ISBN …", "ISSN …" texts and dcterms:URI values of a node's dc:identifier children. */
function identifiersOf(node: Element, f: RecordFields): void {
  const isbns: string[] = [];
  for (const id of children(node, NS.dc, "identifier")) {
    const uri = child(id, NS.dcterms, "URI");
    if (uri) {
      const v = childText(uri, NS.rdf, "value");
      if (v && !f.url) f.url = v;
      continue;
    }
    const v = content(id);
    const sp = v.indexOf(" ");
    const label = sp > 0 ? v.slice(0, sp).toUpperCase() : "";
    const rest = sp > 0 ? v.slice(sp + 1) : v;
    if (label === "DOI") f.doi ??= doiOf(rest);
    else if (label === "ISBN") isbns.push(rest);
    else if (label === "ISSN") f.issn ??= issnOf(rest);
    else if (!f.doi && doiOf(v)) f.doi = doiOf(v);
  }
  const about = aboutOf(node);
  if (about.toLowerCase().startsWith("urn:isbn:")) isbns.push(about.slice(9));
  if (about.toLowerCase().startsWith("urn:issn:")) f.issn ??= issnOf(about.slice(9));
  if (isbns.length) f.isbn = [...new Set([...(f.isbn ?? []), ...isbnsOf(isbns)])];
}

function citekeyOf(item: Element): string | undefined {
  const direct = childText(item, NS.z, "citationKey");
  if (direct) return direct.slice(0, 1000);
  for (const d of children(item, NS.dc, "description")) {
    for (const line of (d.textContent ?? "").slice(0, 64 * 1024).split("\n")) {
      const t = line.trim();
      if (t.toLowerCase().startsWith("citation key:")) {
        const k = text(t.slice(13));
        if (k) return k.slice(0, 1000);
      }
    }
  }
  return undefined;
}

/** What one node of `dcterms:isPartOf` says of the works in it. */
interface Part {
  kind: "series" | "section" | "container";
  title: string;
  volume: string;
  number: string;
  /** Whether its number is an issue: that of a journal, magazine or newspaper. */
  numbered: boolean;
  ids: RecordFields;
  /** The nodes it is itself in. */
  within: Element[];
}
const PERIODICALS = new Set(["Journal", "Periodical", "Newspaper"]);
/** Nodes looked at for one work: a section, its newspaper and a series are three. */
const MAX_PARTS = 50;

/** The nodes an item or a part is in: named (rdf:resource) or written inside. */
function* isPartOf(e: Element, byAbout: Map<string, Element>): Generator<Element> {
  for (const part of children(e, NS.dcterms, "isPartOf")) {
    const r = resourceOf(part);
    const node = r ? byAbout.get(r) : (children(part).next().value as Element | undefined);
    if (node) yield node;
  }
}

function readPart(node: Element, byAbout: Map<string, Element>): Part {
  const kind = is(node, NS.bib, "Series") ? "series" : is(node, NS.bib, "Part") ? "section" : "container";
  const ids: RecordFields = {};
  if (kind === "container") identifiersOf(node, ids);
  const within: Element[] = [];
  for (const e of isPartOf(node, byAbout)) if (within.push(e) >= MAX_PARTS) break;
  return {
    kind,
    title: childText(node, NS.dc, "title") || (kind === "series" ? childText(node, NS.dcterms, "alternative") : ""),
    volume: childText(node, NS.prism, "volume"),
    number: kind === "series" ? childText(node, NS.dc, "identifier") : childText(node, NS.prism, "number"),
    numbered: node.namespaceURI === NS.bib && PERIODICALS.has(node.localName ?? ""),
    ids,
    within,
  };
}

/** Types whose `prism:number` is no number of the work (Zotero's archive ID and identifier). */
const NO_NUMBER = new Set(["preprint", "dataset"]);
/** Types whose `prism:edition` is the version of a program or of data. */
const NO_EDITION = new Set(["computerProgram", "dataset"]);
/** Types whose `z:medium` is a file format or a binding, which the import from Zotero's folder does not read either. */
const NO_MEDIUM = new Set(["book", "bookSection", "dataset"]);

/** The place of a publisher: vcard:adr → vcard:Address → vcard:locality. */
function placeOf(org: Element | undefined): string {
  const adr = org && child(org, NS.vcard, "adr");
  const address = adr && child(adr, NS.vcard, "Address");
  return address ? childText(address, NS.vcard, "locality") : "";
}

/**
 * Container, volume, issue, pages, edition, place and series of an item (FR-1043). The container is the first work with a
 * title it is in; the section of a newspaper is none, but leads to it. `partOf`: a part as read once, however many are in it.
 */
function placeInWorks(e: Element, itemType: string, place: string, f: RecordFields, byAbout: Map<string, Element>, partOf: (node: Element) => Part): void {
  let volume = childText(e, NS.prism, "volume");
  let number = childText(e, NS.prism, "number");
  let issue = "";
  let series: Part | undefined;
  const todo: Element[] = [];
  for (const node of isPartOf(e, byAbout)) if (todo.push(node) >= MAX_PARTS) break;
  const seen = new Set<Element>();
  for (let i = 0; i < todo.length && i < MAX_PARTS; i++) {
    const node = todo[i]!;
    if (seen.has(node)) continue;
    seen.add(node);
    const p = partOf(node);
    if (p.kind === "series") {
      series ??= p;
      continue;
    }
    if (p.kind === "container") {
      if (f.container) continue;
      if (p.title) f.container = p.title;
      f.doi ??= p.ids.doi;
      f.issn ??= p.ids.issn;
      f.url ||= p.ids.url;
      if (p.ids.isbn) f.isbn = [...new Set([...(f.isbn ?? []), ...p.ids.isbn])];
      volume ||= p.volume;
      if (p.numbered) issue ||= p.number;
      else number ||= p.number;
    }
    todo.push(...p.within);
  }
  Object.assign(
    f,
    biblioOf({
      volume,
      issue,
      page: childText(e, NS.bib, "pages"),
      edition: NO_EDITION.has(itemType) ? "" : childText(e, NS.prism, "edition"),
      publisherPlace: place,
      collectionTitle: series?.title,
      collectionNumber: series?.number,
      numberOfPages: childText(e, NS.z, "numPages"),
      genre: childText(e, NS.z, "type") || childText(e, NS.dc, "type"),
      medium: NO_MEDIUM.has(itemType) ? "" : childText(e, NS.z, "medium") || childText(e, NS.dcterms, "medium"),
      number: NO_NUMBER.has(itemType) ? "" : number,
    }),
  );
}

interface RdfRecord {
  key: string;
  /** ScanItem.formerFamily. */
  formerFamily?: string;
  fields: RecordFields;
  files: string[];
  folderPath: string[];
}

/** Items of a Zotero RDF export (see the module comment). */
export function rdfRecords(src: string): RdfRecord[] {
  const root = parseRdf(src);
  const byAbout = new Map<string, Element>();
  const tops: Element[] = [];
  for (const e of children(root)) {
    tops.push(e);
    const a = aboutOf(e);
    if (a && !byAbout.has(a)) byAbout.set(a, e);
  }
  // Collections: names, parents, and the first collection (document order) of each member.
  const collName = new Map<string, string>();
  const parent = new Map<string, string>();
  const firstColl = new Map<string, string>();
  for (const e of tops) {
    if (!is(e, NS.z, "Collection")) continue;
    const id = aboutOf(e);
    if (!id) continue;
    collName.set(id, childText(e, NS.dc, "title").slice(0, 200) || "Untitled");
    for (const part of children(e, NS.dcterms, "hasPart")) {
      const r = resourceOf(part);
      if (!r) continue;
      const target = byAbout.get(r);
      if (target && is(target, NS.z, "Collection")) {
        if (!parent.has(r) && r !== id) parent.set(r, id);
      } else if (!firstColl.has(r)) firstColl.set(r, id);
    }
  }
  const pathCache = new Map<string, string[]>();
  const collPath = (id: string): string[] => {
    const cached = pathCache.get(id);
    if (cached) return cached;
    const chain: string[] = [];
    const seen = new Set<string>();
    for (let c: string | undefined = id; c && !seen.has(c) && chain.length < MAX_COLLECTION_DEPTH; c = parent.get(c)) {
      seen.add(c);
      chain.push(collName.get(c) ?? "Untitled");
    }
    const out = chain.reverse();
    pathCache.set(id, out);
    return out;
  };

  // FR-1043: where Zotero writes it now; before, under rdf:resource.
  const attachmentPath = (a: Element) => {
    const [now, before] = [child(a, NS.z, "path"), child(a, NS.rdf, "resource")];
    return (now && resourceOf(now)) || (before ? resourceOf(before) : "");
  };
  const parts = new Map<Element, Part>();
  const partOf = (node: Element) => {
    let p = parts.get(node);
    if (!p) parts.set(node, (p = readPart(node, byAbout)));
    return p;
  };
  const linked = new Set<string>();
  const out: RdfRecord[] = [];
  for (const e of tops) {
    const itemType = childText(e, NS.z, "itemType");
    const isBibType = e.namespaceURI === NS.bib && ELEMENT_TYPES[e.localName ?? ""] !== undefined;
    if (is(e, NS.z, "Attachment") || is(e, NS.z, "Collection") || itemType === "attachment" || itemType === "note") continue;
    if (!isBibType && !itemType) continue;
    const f: RecordFields = { type: (Object.hasOwn(ITEM_TYPES, itemType) ? ITEM_TYPES[itemType] : undefined) ?? (Object.hasOwn(ELEMENT_TYPES, e.localName ?? "") ? ELEMENT_TYPES[e.localName ?? ""] : undefined) ?? "other" };
    const title = childText(e, NS.dc, "title");
    if (title) f.title = title;
    const { creators, formerFamily } = creatorsOf(e, itemType);
    if (creators.length) f.creators = creators;
    const date = childText(e, NS.dc, "date");
    if (date) f.issued = date;
    const pub = child(e, NS.dc, "publisher");
    const org = pub && (children(pub).next().value as Element | undefined);
    if (pub) {
      const name = org ? childText(org, NS.foaf, "name") : content(pub);
      if (name) f.publisher = name;
    }
    identifiersOf(e, f);
    placeInWorks(e, itemType, placeOf(org), f, byAbout, partOf);
    // The container's ISBN (a chapter's book) is not the item's own.
    if (f.type === "chapter" || f.type === "article-journal") delete f.isbn;
    const citekey = citekeyOf(e);
    if (citekey) f.citekey = citekey;
    const tags = tagList(
      (function* () {
        for (const s of children(e, NS.dc, "subject")) {
          const inner = children(s).next().value as Element | undefined;
          // Library call numbers (dcterms:LCC, DDC, UDC) are not tags.
          if (inner && inner.namespaceURI === NS.dcterms && CALL_NUMBERS.has(inner.localName ?? "")) continue;
          yield inner ? childText(inner, NS.rdf, "value") || content(inner) : content(s);
        }
      })(),
    );
    if (tags.length) f.tags = tags;
    const files: string[] = [];
    for (const l of children(e, NS.link, "link")) {
      const r = resourceOf(l);
      if (!r) continue;
      const a = byAbout.get(r);
      if (a && is(a, NS.z, "Attachment")) {
        linked.add(r);
        const p = attachmentPath(a);
        if (p) files.push(p);
      } else if (!a) files.push(r);
      if (files.length >= 50) break;
    }
    const about = aboutOf(e);
    const coll = firstColl.get(about);
    out.push({ key: citekey ?? keyOfAbout(about), fields: f, files, folderPath: coll ? collPath(coll) : [], ...(formerFamily ? { formerFamily } : {}) });
  }
  // Stand-alone attachments.
  for (const e of tops) {
    if (!is(e, NS.z, "Attachment")) continue;
    const about = aboutOf(e);
    if (linked.has(about)) continue;
    const p = attachmentPath(e);
    if (!p) continue;
    const f: RecordFields = {};
    const title = childText(e, NS.dc, "title");
    if (title) f.title = title;
    const tags = tagList([...children(e, NS.dc, "subject")].map((s) => content(s)));
    if (tags.length) f.tags = tags;
    const coll = firstColl.get(about);
    out.push({ key: keyOfAbout(about), fields: f, files: [p], folderPath: coll ? collPath(coll) : [] });
  }
  return out;
}

/** Zotero RDF export (Zotero's "Export Library…" → Zotero RDF, with files). */
export function zoteroRdfAdapter(path: string): ImportSourceAdapter {
  const inner = exportAdapter("zotero-rdf", path, rdfRecords, async (r, keys, baseDir, signal) => {
    const item = await recordItem(keys.next(r.key || undefined), r.fields, r.files.map((p) => linkFromPath(p, baseDir)), { folderPath: r.folderPath, signal });
    return item && r.formerFamily ? { ...item, formerFamily: r.formerFamily } : item;
  });
  return {
    ...inner,
    async *scan(signal, ctx) {
      for await (const item of inner.scan(signal, ctx)) {
        yield item.unreadable === REFMAN_REASONS.tooMany ? { ...item, unreadable: RDF_REASONS.tooMany } : item;
      }
    },
  };
}
