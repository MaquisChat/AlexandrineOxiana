import type { Creator, SourceType } from "@ao/core";

/**
 * FR-1038: the bibliographic details a candidate keeps beside its container and publisher, named as in the record, each
 * with the longest text kept. A longer one is left out, never cut: a shortened number is another number.
 */
export const WORK_DETAIL_MAX = { volume: 200, issue: 200, page: 200, collectionTitle: 1000, publisherPlace: 200 } as const;
export type WorkDetail = keyof typeof WORK_DETAIL_MAX;
export const WORK_DETAILS = Object.keys(WORK_DETAIL_MAX) as WorkDetail[];
/** Longest ISSN kept. */
export const ISSN_MAX = 20;

/** The details `w` holds, within their bounds. */
export function detailsOf(w: Partial<Record<WorkDetail, string>>): Partial<Record<WorkDetail, string>> {
  const out: Partial<Record<WorkDetail, string>> = {};
  for (const k of WORK_DETAILS) {
    const v = w[k];
    if (v && v.length <= WORK_DETAIL_MAX[k]) out[k] = v;
  }
  return out;
}

/**
 * A work a search service offered for a typed reference (Find and acquire, F2): merged across
 * services, every string bounded (title ≤ 1,000 characters, a name ≤ 200, at most 100 creators).
 * `id` is stable for the same work (derived from its DOI, else its ISBN, else title, first family
 * name and year); `providers` lists every service that gave it, in the order asked.
 */
export type WorkCandidate = {
  id: string;
  title: string;
  creators: Creator[];
  issued?: string;
  type: SourceType;
  /** A service calls it a review of a book. For the search's own judgement: the queue does not keep it. */
  bookReview?: true;
  container?: string;
  publisher?: string;
  volume?: string;
  issue?: string;
  /** The pages, or the article's number where it has no pages. */
  page?: string;
  /** The series of a book, or of a chapter's book. */
  collectionTitle?: string;
  publisherPlace?: string;
  identifiers: { doi?: string; isbn?: string[]; issn?: string };
  providers: string[];
};
