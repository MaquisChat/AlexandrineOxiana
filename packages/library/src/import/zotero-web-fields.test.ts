/**
 * FR-1022 for an online library: what Zotero's server sends reads as what the data folder holds does (both go through
 * zotero-common.ts; zotero-local.test.ts has the rest). Against the stand-in Zotero (Z1).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildPdf } from "../../../../tests/fixtures/generate.mjs";
import { FakeZotero, guardNetwork } from "../../tests/zotero/fake-zotero.js";
import { useMemorySecrets } from "../secrets-testing.js";
import { setSecret } from "../secrets.js";
import type { ScanItem } from "./bulk/scan.js";
import { zoteroWebAdapter } from "./zotero-web.js";

const U = "user:42";

let tmp: string;
let z: FakeZotero;
let secrets: ReturnType<typeof useMemorySecrets>;

let unguard: () => void;
beforeAll(() => {
  unguard = guardNetwork();
});
afterAll(() => unguard());

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-zfields-"));
  z = new FakeZotero();
  secrets = useMemorySecrets();
  await setSecret("zotero-api-key", z.key);
});
afterEach(async () => {
  // One way only: nothing but GET ever reached the stand-in.
  expect(z.requests.filter((r) => r.method !== "GET")).toEqual([]);
  await z.agent.close();
  secrets.restore();
  await rm(tmp, { recursive: true, force: true });
});

/** The items of a library ("user:42", "group:9") as the import reads them, by their Zotero keys. */
async function scan(ref: string): Promise<Map<string, ScanItem>> {
  const [libraryType, libraryId] = ref.split(":") as ["user" | "group", string];
  const out = new Map<string, ScanItem>();
  for await (const i of zoteroWebAdapter({ libraryType, libraryId, dispatcher: z.agent, sleep: async () => {} }).scan(new AbortController().signal, { workDir: async () => tmp })) out.set(i.key.slice("zotero:".length), i);
  return out;
}

/** An article with a PDF; returns the function that highlights in it. */
async function readingIn(ref: string) {
  const article = z.addItem(ref, { itemType: "journalArticle", title: "Shared Reading" });
  const pdf = z.addItem(ref, { itemType: "attachment", contentType: "application/pdf", filename: "shared.pdf" }, { parent: article, file: { bytes: await buildPdf({ extra: ref }) } });
  return (data: Record<string, unknown>, by?: { id: number; username: string; name?: string }) =>
    z.addItem(ref, { itemType: "annotation", annotationType: "highlight", annotationText: "x", annotationColor: "#ffd400", annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[10, 20, 110, 40]] }), ...data }, { parent: pdf, ...(by ? { by } : {}) });
}
const annotationsIn = async (ref: string) => Object.fromEntries([...(await scan(ref)).values()].flatMap((i) => i.annotations ?? []).map((a) => [a.key.slice("zotero:".length), a]));

describe("FR-1022: what an online library holds and the app has a place for", () => {
  it("dates, numbers and roles under their item types' own names, and the date of access as the server writes it", async () => {
    const heard = z.addItem(U, { itemType: "case", caseName: "Okafor v. Lagos Island Council", dateDecided: "1998-02-24", docketNumber: "LD/417/97" });
    const seen = z.addItem(U, { itemType: "videoRecording", title: "Lagos at Dawn", creators: [{ creatorType: "creator", firstName: "Ada", lastName: "Nwosu" }], accessDate: "2021-07-01T10:11:12Z" });
    const items = await scan(U);
    expect(items.get(heard)!.referenceMetadata).toMatchObject({ issued: "1998-02-24", number: "LD/417/97" });
    expect(items.get(seen)!.referenceMetadata).toMatchObject({ creators: [{ family: "Nwosu", given: "Ada", role: "author" }], accessed: "2021-07-01T10:11:12.000Z" });
  });

  it("in a group library a highlight without a name of its own has its maker's: the display name, else the user name", async () => {
    z.addGroup(9, "Fieldwork");
    const highlight = await readingIn("group:9");
    const ada = { id: 501, username: "ada_n", name: "Ada Nwosu" };
    const colleagues = highlight({}, ada);
    const signed = highlight({ annotationAuthorName: "Fieldwork Desk" }, ada);
    const own = highlight({}); // made with this account, which has no display name
    const found = await annotationsIn("group:9");
    expect(found[colleagues]!.author).toBe("Ada Nwosu");
    expect(found[signed]!.author).toBe("Fieldwork Desk");
    expect(found[own]!.author).toBe("fake-user");
    // A person's own library: nobody is named.
    const mine = (await readingIn(U))({});
    expect((await annotationsIn(U))[mine]).not.toHaveProperty("author");
    // Not even if the server named the maker there.
    const named = (await readingIn(U))({}, ada);
    expect((await annotationsIn(U))[named]).not.toHaveProperty("author");
  });

  it("a comment keeps its lines, and Zotero's marks are not text", async () => {
    const lined = (await readingIn(U))({ annotationComment: "Compare <i>Chapter 2</i>:\n\nprices < 500 naira & rising" });
    expect((await annotationsIn(U))[lined]!.body).toBe("Compare Chapter 2:\n\nprices < 500 naira & rising");
  });
});
