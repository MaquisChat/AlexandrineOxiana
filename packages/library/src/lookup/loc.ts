/**
 * Library of Congress catalogue through its SRU gateway (MODS records), the ISBN fallback after
 * Open Library. Endpoint and its verification status: docs/adr/0011-metadata-sources.md
 * (documented base URL, not asked from the build sandbox: unverified).
 */
import { toIsbn13, type Creator } from "@ao/core";
import { clean, decodeEntities, normalizeDate, organisationName, parseName } from "../extract/names.js";
import { elements, firstElement, tagIs, textOf, tokens } from "../extract/scan.js";
import { LookupHttpError, LookupSilentError } from "./http.js";
import { requestRules, type LookupContext, type LookupResult } from "./context.js";

export const LOC_SRU_BASE = "https://lx2.loc.gov/sru/lcdb";

const ROLES: Record<string, Creator["role"]> = {
  author: "author",
  aut: "author",
  creator: "author",
  editor: "editor",
  edt: "editor",
  translator: "translator",
  trl: "translator",
  photographer: "photographer",
  interviewer: "interviewer",
  interviewee: "interviewee",
};

/** Text of the first complete `<tag>` element (any namespace prefix). Linear time (scan.ts). */
const text = (xml: string | undefined, tag: string): string | undefined => {
  if (!xml) return undefined;
  const e = firstElement(xml, tag);
  return e ? clean(decodeEntities(textOf(e.inner))) || undefined : undefined;
};
const all = (xml: string, tag: string): Array<{ attrs: string; inner: string }> => [...elements(xml, tag)];

/** The complete `<tag>` elements that stand directly in `xml`, not inside another element (FR-1038). Linear time. */
function direct(xml: string, tag: string): Array<{ attrs: string; inner: string }> {
  const out: Array<{ attrs: string; inner: string }> = [];
  let depth = 0;
  let open: { attrs: string; stop: number } | undefined;
  for (const t of tokens(xml)) {
    if (t.kind !== "tag" || t.self) continue;
    if (!t.end) {
      if (depth++ === 0) open = tagIs(t, tag) ? { attrs: t.attrs, stop: t.stop } : undefined;
    } else if (depth > 0 && --depth === 0 && open) {
      out.push({ attrs: open.attrs, inner: xml.slice(open.stop, t.start) });
      open = undefined;
    }
  }
  return out;
}

/** Without the commas and blanks at its end. Linear time, also on a long run of them. */
function withoutEndComma(s: string): string {
  let end = s.length;
  while (end > 0 && /[\s,]/u.test(s[end - 1]!)) end--;
  return s.slice(0, end);
}

/** Only the first 512 KB of a response is scanned (R52); a MODS record is a few KB. */
export const MAX_LOC_XML = 512 * 1024;

/** Maps the first MODS record of an SRU searchRetrieve response. */
export function mapLocMods(xml: string, isbn13: string): LookupResult | null {
  const mods = firstElement(xml.slice(0, MAX_LOC_XML), "mods")?.inner;
  if (!mods) return null;
  const titleInfo = all(mods, "titleInfo").find((t) => !/type=/u.test(t.attrs))?.inner ?? all(mods, "titleInfo")[0]?.inner;
  const main = text(titleInfo, "title");
  if (!main) return null;
  const nonSortEl = titleInfo ? firstElement(titleInfo, "nonSort") : undefined;
  const nonSort = nonSortEl ? textOf(nonSortEl.inner) : undefined;
  const sub = text(titleInfo, "subTitle");
  const title = clean(`${nonSort ? decodeEntities(nonSort) : ""}${main}`) + (sub ? `: ${sub}` : "");

  const creators: Creator[] = [];
  // Only the names of the record itself: those in <subject> and <relatedItem> are not the book's authors (FR-1038).
  const names = direct(mods, "name");
  const isMain = (n: { attrs: string }) => /\busage="primary"/u.test(n.attrs);
  const hasAuthor = names.some((n) => isMain(n) || /type="personal"/u.test(n.attrs));
  for (const n of names) {
    const organisation = /type="corporate"/u.test(n.attrs);
    if (!organisation && !/type="personal"/u.test(n.attrs)) continue;
    // An added entry of the catalogue (the collection a copy stands in, a sponsor) has often no role and is no author.
    if (organisation && hasAuthor && !isMain(n) && !text(n.inner, "roleTerm")) continue;
    const parts = all(n.inner, "namePart").filter((p) => !/type=/u.test(p.attrs));
    const part = parts[0];
    const roleText = (text(n.inner, "roleTerm") ?? "author").toLowerCase().replace(/[^a-z]/gu, "");
    const role = ROLES[roleText] ?? "contributor";
    if (organisation) {
      const literal = organisationName(parts.map((p) => decodeEntities(textOf(p.inner))).join(" "));
      if (literal) creators.push({ literal, role });
      continue;
    }
    const c = part ? parseName(decodeEntities(textOf(part.inner)), role) : undefined;
    if (c) creators.push(c);
  }

  // The same for the numbers: one in a <relatedItem> is that of another edition or of the series.
  const isbns = direct(mods, "identifier")
    .filter((i) => /type="isbn"/u.test(i.attrs))
    .map((i) => toIsbn13(clean(textOf(i.inner)).split(/\s/u)[0] ?? ""))
    .filter((i): i is string => !!i);
  const issued = normalizeDate(text(mods, "dateIssued"));
  const publisher = withoutEndComma(text(mods, "publisher") ?? "");
  return {
    title,
    creators,
    ...(issued ? { issued } : {}),
    ...(publisher ? { publisher } : {}),
    type: "book",
    identifiers: { isbn: [...new Set([isbn13, ...isbns])] },
    provider: "loc",
  };
}

/**
 * FR-1039: the runs (a run's lookups share one context) in which the Library of Congress gave no answer in time: a
 * network that drops the request costs one wait, not one for every book. A long run (`LookupContext.longRun`) asks again
 * after ten minutes. Until when (ms), by the run.
 */
const silentIn = new WeakMap<object, number>();
const SILENT_MS = 10 * 60_000;

export async function locIsbn(isbn13: string, ctx: LookupContext): Promise<LookupResult | null> {
  const query = `version=1.1&operation=searchRetrieve&query=${encodeURIComponent(`bath.isbn=${isbn13}`)}&maximumRecords=1&recordSchema=mods`;
  const run = ctx.longRun ?? ctx;
  const leftAlone = () => Date.now() < (silentIn.get(run) ?? 0);
  const xml = await ctx.http.getText(`${LOC_SRU_BASE}?${query}`, {
    cacheKey: `loc:isbn:${isbn13}`,
    ttlDays: 30,
    ...requestRules(ctx),
    silentOnce: true,
    beforeAsking: () => {
      if (leftAlone()) throw new LookupSilentError("The metadata service could not be reached");
    },
    // An error page (e.g. "No Connections Available") with status 200 is an outage, never cached.
    validate: (body) => {
      if (!body.slice(0, MAX_LOC_XML).includes("searchRetrieveResponse")) throw new LookupHttpError("The Library of Congress did not return an SRU response");
    },
  }).catch((e: unknown) => {
    // (A question that was not sent does not make the wait longer.)
    if (e instanceof LookupSilentError && !leftAlone()) silentIn.set(run, ctx.longRun ? Date.now() + SILENT_MS : Infinity);
    throw e;
  });
  return xml ? mapLocMods(xml, isbn13) : null;
}
