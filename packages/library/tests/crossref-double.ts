/**
 * Crossref's own rule for `select`, for the stand-ins of its works search (FR-1038): the service refuses the WHOLE
 * search when one name is not on its list (HTTP 400), and each work of an answer holds the fields asked for and nothing
 * else. The names are those of the service's published source (gitlab.com/crossref/rest_api,
 * src/cayenne/api/v1/query.clj, `select-fields`); the refusal is validate.clj's `validate-selects`.
 */
export const CROSSREF_SELECT_FIELDS: ReadonlySet<string> = new Set([
  "DOI", "member", "prefix", "URL", "issued", "created", "deposited", "indexed", "publisher", "references-count",
  "is-referenced-by-count", "type", "content-domain", "relation", "published-online", "published-print", "published",
  "posted", "accepted", "content-created", "approved", "publisher-location", "abstract", "article-number", "volume",
  "issue", "ISBN", "ISSN", "degree", "subject", "alternative-id", "title", "short-title", "original-title", "subtitle",
  "container-title", "short-container-title", "group-title", "archive", "update-policy", "update-to", "updated-by",
  "license", "link", "page", "funder", "assertion", "clinical-trial-number", "issn-type", "event", "reference", "author",
  "editor", "chair", "translator", "standards-body", "score", "resource", "contributor",
]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What Crossref answers to a works search at `path` (with its query) when it knows `body`, a whole answer. */
export function crossrefSearchAnswer(path: string, body: unknown): { statusCode: number; data: string } {
  const select = new URL(`https://api.crossref.org${path}`).searchParams.get("select");
  if (select === null) return { statusCode: 200, data: JSON.stringify(body) };
  const names = select.split(",");
  const unknown = names.filter((n) => !CROSSREF_SELECT_FIELDS.has(n));
  if (unknown.length) {
    const message = unknown.map((n) => ({
      type: "select-not-available",
      value: n,
      message: `Select '${n}' specified but there is no such select for this route. Valid selects for this route are: ${[...CROSSREF_SELECT_FIELDS].join(", ")}`,
    }));
    return { statusCode: 400, data: JSON.stringify({ status: "failed", "message-type": "validation-failure", message }) };
  }
  if (!isRecord(body) || !isRecord(body.message) || !Array.isArray(body.message.items)) return { statusCode: 200, data: JSON.stringify(body) };
  const items = body.message.items.map((w: unknown) => (isRecord(w) ? Object.fromEntries(Object.entries(w).filter(([k]) => names.includes(k))) : w));
  return { statusCode: 200, data: JSON.stringify({ ...body, message: { ...body.message, items } }) };
}
