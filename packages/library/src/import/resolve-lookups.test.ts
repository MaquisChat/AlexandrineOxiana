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
    .reply((o) => (String(o.path).startsWith("/works?") ? json(200, { meta: { count: openalexFinds.length }, results: openalexFinds }) : json(404, { error: "Not Found" })))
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
const resolve = async (path: string) => resolveItem({ path, mime: "application/pdf" }, ctx());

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
    // The tag stood inside a word: read either way it is the same title.
    ["Postmodernism in Upland Towns", "Post<i>modern</i>ism in Upland Towns", "Post modern ism in Upland Towns"],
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
