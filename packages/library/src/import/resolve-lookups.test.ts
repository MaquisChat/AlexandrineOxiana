/**
 * FR-1038: what an import makes of the lookup services' answers as the services really give them (their documentation and
 * recorded answers). The works and people are made up; nothing reaches the network.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_GOVERNANCE, primary } from "@ao/core";
import { buildPdf } from "../../../../tests/fixtures/generate.mjs";
import { shutdownExtractors } from "../extract/index.js";
import { HttpClient, type LookupContext } from "../lookup/index.js";
import { resolveItem } from "./resolve.js";

let tmp: string;
let agent: MockAgent;
/** Crossref's works by DOI; what OpenAlex's search of works finds; anything else is not known to them. */
let crossref: Map<string, Record<string, unknown>>;
let openalexFinds: unknown[];
/** What OpenAlex answers to a DOI; undefined: it does not know it. */
let openalexDoi: unknown;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-fr1038-"));
});
afterAll(async () => {
  await shutdownExtractors();
  await rm(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  crossref = new Map();
  openalexFinds = [];
  openalexDoi = undefined;
  agent = new MockAgent();
  agent.disableNetConnect();
  const json = (statusCode: number, body: unknown) => ({ statusCode, data: JSON.stringify(body), responseOptions: { headers: { "content-type": "application/json" } } });
  agent
    .get("https://api.crossref.org")
    .intercept({ path: () => true, method: "GET" })
    .reply((o) => {
      const w = crossref.get(decodeURIComponent(String(o.path).slice("/works/".length)));
      return w ? json(200, { status: "ok", "message-type": "work", message: w }) : json(404, "Resource not found.");
    })
    .persist();
  agent
    .get("https://api.openalex.org")
    .intercept({ path: () => true, method: "GET" })
    .reply((o) => (String(o.path).startsWith("/works?") ? json(200, { meta: { count: openalexFinds.length }, results: openalexFinds }) : openalexDoi ? json(200, openalexDoi) : json(404, { error: "Not Found" })))
    .persist();
});
afterEach(async () => {
  await agent.close();
});

const ctx = (): { projectId: string; patterns: []; lookup: LookupContext } => ({
  projectId: "p",
  patterns: [],
  lookup: {
    http: new HttpClient({ libraryRoot: join(tmp, `Lib-${Math.random().toString(36).slice(2)}`), dispatcher: agent, sleep: async () => {}, maxRetries: 0, env: {} }),
    policy: { ...DEFAULT_GOVERNANCE, processing: { ...DEFAULT_GOVERNANCE.processing, metadata_lookup: ["crossref", "openalex"] } },
    projectId: "p",
    actor: "tester",
    sensitive: false,
    titleSearchAllowed: true,
  },
});

/** A PDF with its own title (and author) and these lines on its first page. */
async function pdf(o: { title?: string; author?: string; lines?: string[]; name?: string }): Promise<string> {
  const p = join(tmp, o.name ?? `${Math.random().toString(36).slice(2)}.pdf`);
  await writeFile(p, await buildPdf({ ...(o.title ? { title: o.title } : {}), ...(o.author ? { author: o.author } : {}), lines: o.lines ?? ["Some text on the first page."] }));
  return p;
}
const resolve = async (path: string, more: Partial<Parameters<typeof resolveItem>[0]> = {}) => resolveItem({ path, mime: "application/pdf", ...more }, ctx());

const DOI = "10.5555/ao.import.hamra";
const article = (over: Record<string, unknown> = {}) => ({
  DOI,
  type: "journal-article",
  title: ["The Upland Hamra Trade at 50"],
  author: [{ given: "Amara", family: "Okafor", sequence: "first", affiliation: [] }],
  issued: { "date-parts": [[2019, 5]] },
  "container-title": ["Journal of Race &amp; Class"],
  publisher: "Harbour &amp; Sons",
  volume: "12",
  issue: "3",
  page: "201-219",
  ISSN: ["2378-0231"],
  ...over,
});

describe("an article's own DOI (FR-1038)", () => {
  it("whose title in the answer already holds the subtitle is kept", async () => {
    const own = "Class and Taste: A Study of Reading Groups in Upland Towns";
    crossref.set(DOI, article({ title: [own], subtitle: ["A Study of Reading Groups in Upland Towns"] }));
    const r = await resolve(await pdf({ title: own, lines: [own, "Amara Okafor", `https://doi.org/${DOI}`] }));
    expect(r.confidence).toBe(0.97);
    expect(primary(r.draft.title)).toBe(own);
    expect(r.draft.identifiers.doi).toBe(DOI);
  });

  it.each([
    ["The Upland Hamra Trade at 50", "The Upland<i>Hamra</i>Trade at 50", "The Upland Hamra Trade at 50"],
    ["Race, Class & Gender in Upland Towns", "Race, Class &amp; Gender in Upland Towns", "Race, Class & Gender in Upland Towns"],
    // The tag stood inside a word: read either way it is the same title, and the file's own shows that it is one word.
    ["Postmodernism in Upland Towns", "Post<i>modern</i>ism in Upland Towns", "Postmodernism in Upland Towns"],
    ["Neoliberalism and Latinx Workers", "Neo<i>liberal</i>ism<i>and</i>Latin<i>x</i> Workers", "Neoliberalism and Latinx Workers"],
  ])("a file titled %j is known by its DOI although the service's title holds tags or codes", async (own, given, stored) => {
    crossref.set(DOI, article({ title: [given] }));
    const r = await resolve(await pdf({ title: own, lines: [own, "Amara Okafor", `https://doi.org/${DOI}`] }));
    expect(r.titleConflict).toBe(false);
    expect(r.confidence).toBe(0.97);
    expect(primary(r.draft.title)).toBe(stored);
    expect(primary(r.draft.container!)).toBe("Journal of Race & Class");
    expect(r.draft).toMatchObject({ creators: [{ given: "Amara", family: "Okafor" }], issued: "2019-05", publisher: "Harbour & Sons", volume: "12", issue: "3", page: "201-219", identifiers: { doi: DOI, issn: "2378-0231" } });
  });
});

describe("a word that only the file's name writes as one (FR-1038)", () => {
  it("is not cut, although the title inside the file cuts it", async () => {
    crossref.set(DOI, article({ title: ["Latin<i>x</i> Lives in Upland Towns"] }));
    const r = await resolve(await pdf({ name: "Okafor - 2019 - Latinx Lives in Upland Towns.pdf", title: "Latin x Lives in Upland Towns", lines: ["Amara Okafor", `https://doi.org/${DOI}`] }));
    expect(r.candidates.map((c) => c.title)).toEqual(["Latinx Lives in Upland Towns"]);
  });
});

describe("a DOI that only OpenAlex knows (FR-1038)", () => {
  it("its answer too is read by the file's own title", async () => {
    openalexDoi = found({ title: "Latin<i>x</i> Lives in Upland Towns", by: ["Amara Okafor"], year: 2019, doi: "10.5555/ao.fixture.only" });
    const r = await resolve(await pdf({ title: "Latinx Lives in Upland Towns", lines: ["Amara Okafor", "https://doi.org/10.5555/ao.fixture.only"] }));
    expect([primary(r.draft.title), ...r.candidates.map((c) => c.title)]).toContain("Latinx Lives in Upland Towns");
    expect(JSON.stringify(r)).not.toContain("Latin x");
  });
});

/** A work as OpenAlex's search of works gives it. */
const found = (o: { title: string; by: string[]; year: number; type?: string; doi?: string }) => ({
  id: "https://openalex.org/W1",
  doi: o.doi ? `https://doi.org/${o.doi}` : null,
  title: o.title,
  type: o.type ?? "article",
  publication_year: o.year,
  publication_date: `${o.year}-03-04`,
  publication_date_precision: "day",
  authorships: o.by.map((n) => ({ author: { display_name: n } })),
  primary_location: { source: { display_name: "Journal of Other Things", type: "journal" } },
  biblio: { volume: "3", issue: "1", first_page: "1", last_page: "9" },
});
const BOOK = "The Standing of Working People in Upland Towns";

describe("a review found by the title of the book it reviews (FR-1047)", () => {
  it.each([
    ["OpenAlex calls it a book review", { type: "book-review", by: ["Rick Harbour", "Michele Lamonde"] }],
    ["OpenAlex calls it a book review, by the same author", { type: "book-review", by: ["Michele Lamonde"] }],
    ["the file's author is only a later author of an article", { by: ["Rick Harbour", "Michele Lamonde"] }],
  ])("%s: it is offered, and the file keeps its own details", async (_what, o) => {
    openalexFinds = [found({ title: BOOK, year: 2002, ...o })];
    const r = await resolve(await pdf({ title: BOOK, author: "Michele Lamonde", name: `Lamonde - 2001 - ${BOOK}.pdf` }));
    expect(primary(r.draft.title)).toBe(BOOK);
    expect(r.draft.creators).toEqual([{ given: "Michele", family: "Lamonde", role: "author" }]);
    expect(r.draft.container).toBeUndefined();
    expect(r.draft.volume).toBeUndefined();
    expect(r.draft.issued).toBe("2001");
    expect(r.fieldEvidence.some((e) => e.source.kind === "lookup")).toBe(false);
    expect(r.candidates.map((c) => c.container)).toEqual(["Journal of Other Things"]);
  });

  it("the book itself, found beside its review, is taken", async () => {
    openalexFinds = [found({ title: BOOK, by: ["Rick Harbour", "Michele Lamonde"], year: 2002, type: "book-review", doi: "10.5555/ao.fixture.review" }), { ...found({ title: BOOK, by: ["Michele Lamonde"], year: 2000, type: "book" }), primary_location: { source: { display_name: "Invented eBooks", type: "ebook platform", host_organization_name: "Harbour Books" } }, biblio: null }];
    const r = await resolve(await pdf({ title: BOOK, author: "Michele Lamonde" }));
    expect(r.draft).toMatchObject({ type: "book", issued: "2000-03-04", publisher: "Harbour Books" });
    expect(r.candidates).toHaveLength(2);
  });
});

describe("a work of the same title that is another author's or another year's (FR-1048)", () => {
  const T = "The Politics of Everyday Life";
  const other = { title: T, by: ["John Smith"], year: 1987 };
  const taken = (r: Awaited<ReturnType<typeof resolve>>) => r.fieldEvidence.some((e) => e.source.kind === "lookup");

  it("another author than the file's own details name: the file's stay, the answer is offered", async () => {
    openalexFinds = [found(other)];
    const r = await resolve(await pdf({ title: T, author: "Ana Lopez" }));
    expect(taken(r)).toBe(false);
    expect(r.draft.creators).toEqual([{ given: "Ana", family: "Lopez", role: "author" }]);
    expect(r.draft.issued).toBeUndefined();
    expect(r.draft.container).toBeUndefined();
    expect(r.evidence).toMatchObject({ method: "embedded" });
    expect(r.candidates.map((c) => c.creators[0]!.family)).toEqual(["Smith"]);
  });

  it("another author or another year than the file's name says: the same", async () => {
    openalexFinds = [found(other)];
    const byName = await resolve(await pdf({ name: `Lopez - 2019 - ${T}.pdf` }));
    expect(taken(byName)).toBe(false);
    expect(byName.draft).toMatchObject({ creators: [{ literal: "Lopez" }], issued: "2019" });
    expect(byName.candidates).toHaveLength(1);
    openalexFinds = [found({ ...other, by: ["Ana Lopez"] })];
    const byYear = await resolve(await pdf({ name: `Lopez - 2019 - ${T}.pdf` }));
    expect(taken(byYear)).toBe(false);
    expect(byYear.draft.issued).toBe("2019");
    expect(byYear.candidates).toHaveLength(1);
  });

  it("a title found by the search is read by the file's own words too", async () => {
    openalexFinds = [found({ title: "Latin<i>x</i> Workers in<i>Upland</i>Towns", by: ["Ana Lopez"], year: 2019 })];
    const r = await resolve(await pdf({ title: "Latinx Workers in Upland Towns", author: "Ana Lopez" }));
    expect(taken(r)).toBe(true);
    expect(primary(r.draft.title)).toBe("Latinx Workers in Upland Towns");
  });

  it("another author or another year than its sidecar says: the same", async () => {
    const ris = async (...lines: string[]) => {
      const p = join(tmp, `${Math.random().toString(36).slice(2)}.ris`);
      await writeFile(p, ["TY  - JOUR", `TI  - ${T}`, ...lines, "ER  - ", ""].join("\n"));
      return [p];
    };
    openalexFinds = [found(other)];
    const byName = await resolve(await pdf({}), { sidecarPaths: await ris("AU  - Lopez, Ana") });
    expect(taken(byName)).toBe(false);
    expect(byName.draft.container).toBeUndefined();
    expect(byName.candidates).toHaveLength(1);
    const byYear = await resolve(await pdf({}), { sidecarPaths: await ris("PY  - 2019") });
    expect(taken(byYear)).toBe(false);
    expect(byYear.candidates).toHaveLength(1);
  });

  it("another author or another year than its reference data say: the same", async () => {
    openalexFinds = [found(other)];
    for (const referenceMetadata of [{ creators: [{ given: "Ana", family: "Lopez", role: "author" as const }] }, { issued: "2019" }]) {
      const r = await resolve(await pdf({ title: T }), { referenceMetadata });
      expect(taken(r)).toBe(false);
      expect(r.candidates).toHaveLength(1);
    }
  });

  it("two years apart is another work", async () => {
    for (const year of [2017, 2021]) {
      openalexFinds = [found({ title: T, by: ["Ana Lopez"], year })];
      const r = await resolve(await pdf({ name: `Lopez - 2019 - ${T}.pdf` }));
      expect(taken(r)).toBe(false);
      expect(r.candidates).toHaveLength(1);
    }
  });

  it("the work that is taken is among the suggestions, however far down it stood in the answer", async () => {
    openalexFinds = [["John Smith", 1987], ["Eva Jones", 1990], ["Tom Brown", 1991], ["Ana Lopez", 2019]].map(([by, year], i) => found({ title: T, by: [by as string], year: year as number, doi: `10.5555/ao.fixture.n${i + 1}` }));
    const r = await resolve(await pdf({ name: `Lopez - 2019 - ${T}.pdf` }));
    expect(r.draft).toMatchObject({ creators: [{ family: "Lopez" }], issued: "2019-03-04" });
    expect(r.candidates.map((c) => c.creators[0]!.family)).toEqual(["Lopez", "Smith", "Jones"]);
    expect(r.candidates[0]!.identifiers.doi).toBe("10.5555/ao.fixture.n4");
  });

  it("the right work further down in the answer is taken", async () => {
    openalexFinds = [found({ ...other, doi: "10.5555/ao.fixture.other" }), found({ title: T, by: ["Ana Lopez"], year: 2019, doi: "10.5555/ao.fixture.own" })];
    const r = await resolve(await pdf({ name: `Lopez - 2019 - ${T}.pdf` }));
    expect(r.draft).toMatchObject({ creators: [{ given: "Ana", family: "Lopez" }], issued: "2019-03-04" });
    expect(r.candidates).toHaveLength(2);
  });

  it.each([
    ["Lopez", ["Ana López García"], 2019],
    ["Garcia Lopez", ["Ana García-López"], 2019],
    ["Lopez & Smith", ["Ana Lopez", "John Smith"], 2019],
    ["Lopez et al", ["Ana Lopez", "John Smith"], 2019],
    ["van der Berg", ["Anna van der Berg"], 2019],
    // The year of the printed issue beside the year online.
    ["Lopez", ["Ana Lopez"], 2020],
    // Names in different scripts cannot be compared; a work without a name or a year contradicts nothing.
    ["Lopez", ["安娜"], 2019],
    ["Le", ["Minh Le"], 2019],
    ["Mueller", ["Eva Müller"], 2019],
    ["Lopez", [], 2019],
  ])("the file says %s, 2019; the work is by %j, %d: taken as before", async (name, by, year) => {
    openalexFinds = [found({ title: T, by, year })];
    expect(taken(await resolve(await pdf({ name: `${name} - 2019 - ${T}.pdf` })))).toBe(true);
  });

  it("a file that names no author and no year: taken as before", async () => {
    openalexFinds = [found(other)];
    const r = await resolve(await pdf({ title: T }));
    expect(taken(r)).toBe(true);
    expect(r.draft).toMatchObject({ creators: [{ given: "John", family: "Smith" }], issued: "1987-03-04" });
  });
});
