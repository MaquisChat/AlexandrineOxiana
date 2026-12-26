/**
 * What OpenAlex's search of works does with the words of `works?search=` (FR-1040), for the tests that stand in for it.
 *
 * The real service looks for the words in a work's title, its other titles, its abstract and its full text, and gives a
 * work only when EVERY word stands there (small words are left out). It never looks at the authors' names, the journal
 * or the year (its documentation: "Don't put their name in `search`"; its published code joins the words with "and").
 * A stand-in that answers any words hides that a question with a name in it finds nothing.
 *
 * Here a work's own text is its title and its abstract, in the service's form (`abstract_inverted_index`: each word with
 * its places). A test whose work is to be found by a word that is not in the title puts that word into the abstract.
 */
const SMALL = new Set(
  "a an and are as at be but by for if in into is it no not of on or such that the their then there these they this to was will with".split(" "),
);
const wordsOf = (s: unknown): string[] => (typeof s === "string" ? (s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) : []);

/** The works among `known` (in the service's shape) that OpenAlex would give for the words `search`, in their order. */
export function openAlexFinds(search: string, known: readonly unknown[]): unknown[] {
  const asked = wordsOf(search).filter((w) => !SMALL.has(w));
  return known.filter((w) => {
    const x = (w ?? {}) as Record<string, unknown>;
    const text = new Set([...wordsOf(x.title), ...wordsOf(x.display_name), ...Object.keys((x.abstract_inverted_index as object | null | undefined) ?? {}).flatMap(wordsOf)]);
    return asked.length > 0 && asked.every((a) => text.has(a));
  });
}

/** The service's whole answer to `path` (`/works?search=…&per-page=…`), as JSON, when it knows the works `known`. */
export function openAlexSearchAnswer(path: string, known: readonly unknown[]): string {
  const q = new URLSearchParams(path.split("?")[1] ?? "");
  const found = openAlexFinds(q.get("search") ?? "", known);
  const per = Number(q.get("per-page") ?? "25");
  return JSON.stringify({ meta: { count: found.length, page: 1, per_page: per }, results: found.slice(0, per) });
}
