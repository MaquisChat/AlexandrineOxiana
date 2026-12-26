import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_GOVERNANCE, type GovernanceConfig } from "@ao/core";
import { Agent, MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyRing } from "../crypto/keys.js";
import type { Deps } from "../deps.js";
import { createLibrary } from "../library.js";
import { openTestRepo } from "../repo/testing.js";
import { datePartsToEdtf, mapCrossref } from "./crossref.js";
import { mapLocMods } from "./loc.js";
import { DEFAULT_ATTEMPT_TIMEOUT_MS, HttpClient, LookupHttpError, LookupSilentError, USER_AGENT, retryAfterMs } from "./http.js";
import { mapOpenAlex } from "./openalex.js";
import { byCreator, lookupContextFor, lookupDoi, lookupIsbn, searchTitle, type LookupContext } from "./index.js";
import { openAlexSearchAnswer } from "../../tests/stand-ins/openalex-words.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/lookup");
const fixture = (n: string) => readFileSync(join(FIX, n), "utf8");
const JSON_HEADERS = { headers: { "content-type": "application/json" } };

const DOI = "10.5555/ao.fixture.2021.001";
const ISBN = "9780262033848";
const UA = "AlexandrineOxiana/0.0.0 (+https://github.com/maquiscatta-sys/AlexandrineOxiana)";
// Not a real address: example.org is reserved for documentation (RFC 2606).
const EMAIL = "researcher@example.org";

let tmp: string;
let agent: MockAgent;
let now: number;
let sleeps: number[];
let notes: string[];

const sleep = async (ms: number) => {
  sleeps.push(ms);
  now += ms;
};

function client(extra: Partial<ConstructorParameters<typeof HttpClient>[0]> = {}): HttpClient {
  return new HttpClient({ libraryRoot: join(tmp, "Lib"), dispatcher: agent, clock: () => now, sleep, ...extra });
}

function policy(providers: string[]): GovernanceConfig {
  return { ...DEFAULT_GOVERNANCE, processing: { ...DEFAULT_GOVERNANCE.processing, metadata_lookup: providers } };
}

function ctx(http: HttpClient, providers: string[] | null = ["crossref", "openalex", "openlibrary", "loc"], extra: Partial<LookupContext> = {}): LookupContext {
  return {
    http,
    policy: providers ? policy(providers) : null,
    projectId: "P1",
    actor: "tester",
    clock: () => new Date("2026-11-10T12:00:00Z"),
    debug: (n) => notes.push(n),
    sensitive: false,
    ...extra,
  };
}

const crossref = () => agent.get("https://api.crossref.org");
const openalex = () => agent.get("https://api.openalex.org");
const openlibrary = () => agent.get("https://openlibrary.org");
const loc = () => agent.get("https://lx2.loc.gov");
const CR_PATH = `/works/${DOI}`;
const OA_PATH = `/works/doi:${DOI}`;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-lookup-"));
  agent = new MockAgent();
  agent.disableNetConnect();
  now = 1_000_000;
  sleeps = [];
  notes = [];
});

afterEach(async () => {
  await agent.close();
  await rm(tmp, { recursive: true, force: true });
});

describe("lookupDoi", () => {
  it("maps a recorded Crossref response", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    const r = await lookupDoi(DOI, ctx(client()));
    expect(r).toEqual({
      title: "Rivers and Memory in Upland Villages",
      creators: [
        { given: "Amara", family: "Okafor", role: "author" },
        { given: "Henrik", family: "Lindqvist", role: "author" },
      ],
      issued: "2021-03-04",
      container: "Journal of Upland Studies",
      publisher: "Example University Press",
      volume: "12",
      issue: "3",
      page: "201-219",
      edition: "2",
      type: "article-journal",
      identifiers: { doi: DOI, issn: "1234-5679" },
      provider: "crossref",
    });
    agent.assertNoPendingInterceptors();
  });

  it("serves the second call from the on-disk cache (one request), file named sha256(cacheKey), 0600 in a 0700 dir", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS).times(1);
    const http = client({ contactEmailFor: () => EMAIL });
    const first = await lookupDoi(DOI, ctx(http));
    const second = await lookupDoi(DOI, ctx(http));
    expect(second).toEqual(first);
    // A fresh client (no memory cache) reads the disk cache: still no second request.
    const third = await lookupDoi(DOI, ctx(client()));
    expect(third).toEqual(first);
    agent.assertNoPendingInterceptors();

    const dir = join(tmp, "Lib", ".cache", "lookups");
    const files = await readdir(dir);
    expect(files).toEqual([`${createHash("sha256").update(`crossref:doi:${DOI}`).digest("hex")}.json`]);
    if (process.platform !== "win32") {
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
      expect((await stat(join(dir, files[0]!))).mode & 0o777).toBe(0o600);
    }
    const raw = await readFile(join(dir, files[0]!), "utf8");
    expect(raw).not.toContain(EMAIL);
    expect(raw.toLowerCase()).not.toContain("user-agent");
    expect(raw).not.toContain("AlexandrineOxiana/");
  });

  it("an expired cache entry (older than 30 days) is fetched again", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS).times(2);
    await lookupDoi(DOI, ctx(client()));
    now += 31 * 86_400_000;
    await lookupDoi(DOI, ctx(client()));
    agent.assertNoPendingInterceptors();
  });

  it("sensitive lookups (encrypted project) are cached in memory only", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS).times(1);
    const http = client();
    const c = ctx(http, undefined, { sensitive: true });
    const a = await lookupDoi(DOI, c);
    const b = await lookupDoi(DOI, c);
    expect(b).toEqual(a);
    agent.assertNoPendingInterceptors();
    expect(existsSync(join(tmp, "Lib", ".cache", "lookups")) ? await readdir(join(tmp, "Lib", ".cache", "lookups")) : []).toEqual([]);
  });

  it("purgeSensitive() forgets sensitive responses (project locked)", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS).times(2);
    const http = client();
    const c = ctx(http, undefined, { sensitive: true });
    await lookupDoi(DOI, c);
    http.purgeSensitive();
    await lookupDoi(DOI, c); // asked again: the memory entry is gone
    agent.assertNoPendingInterceptors();
  });

  it("retries after 429 (honouring Retry-After) and succeeds", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(429, "slow down", { headers: { "retry-after": "2" } });
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    const r = await lookupDoi(DOI, ctx(client()));
    expect(r?.provider).toBe("crossref");
    expect(sleeps).toContain(2000);
    agent.assertNoPendingInterceptors();
  });

  it("FR-1021: a Retry-After with a fraction (12.5) is kept, rounded up to whole seconds; whole seconds, dates and anything else are read as before", async () => {
    const at = Date.parse("2026-11-25T10:00:00.000Z");
    const rows: Array<[string | undefined, number | undefined]> = [
      ["12.5", 13_000],
      ["33.333333333333", 34_000],
      ["0.25", 1_000],
      ["7.0", 7_000],
      [" 2.5 ", 3_000],
      ["0", 0],
      ["120", 120_000],
      ["Wed, 25 Nov 2026 10:01:00 GMT", 60_000],
      ["Wed, 25 Nov 2026 09:00:00 GMT", 0],
      ["soon", undefined],
      ["", undefined],
      [undefined, undefined],
    ];
    expect(rows.map(([v]) => [v, retryAfterMs(v, at)])).toEqual(rows);
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(429, "slow down", { headers: { "retry-after": "1.2" } });
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    expect((await lookupDoi(DOI, ctx(client())))?.provider).toBe("crossref");
    expect(sleeps).toEqual([2000]);
  });

  it("caps Retry-After and backs off exponentially on 5xx", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(503, "", { headers: { "retry-after": "86400" } });
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(502, "");
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(500, "");
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    const r = await lookupDoi(DOI, ctx(client({ maxRetryAfterMs: 30_000 })));
    expect(r?.provider).toBe("crossref");
    expect(sleeps).toEqual([30_000, 1_000, 2_000]);
  });

  it("after 3 failed retries the provider is given up and the next one is tried", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(500, "").times(4);
    openalex().intercept({ path: OA_PATH, method: "GET" }).reply(200, fixture("openalex-work.json"), JSON_HEADERS);
    const r = await lookupDoi(DOI, ctx(client()));
    expect(r?.provider).toBe("openalex");
    agent.assertNoPendingInterceptors();
  });

  it("throws when every allowed provider fails", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(500, "").times(4);
    openalex().intercept({ path: OA_PATH, method: "GET" }).reply(400, "bad");
    await expect(lookupDoi(DOI, ctx(client()))).rejects.toBeInstanceOf(LookupHttpError);
  });

  it("denied crossref → falls back to OpenAlex, silently (debug note only)", async () => {
    openalex().intercept({ path: OA_PATH, method: "GET" }).reply(200, fixture("openalex-work.json"), JSON_HEADERS);
    const r = await lookupDoi(DOI, ctx(client(), ["openalex"]));
    expect(r).toEqual({
      title: "Rivers and Memory in Upland Villages",
      creators: [
        { given: "Amara", family: "Okafor", role: "author" },
        { given: "Henrik", family: "Lindqvist", role: "author" },
      ],
      issued: "2021-03-04",
      container: "Journal of Upland Studies",
      publisher: "Example University Press",
      volume: "12",
      issue: "3",
      page: "201–219",
      type: "article-journal",
      identifiers: { doi: DOI, issn: "1234-5679" },
      provider: "openalex",
    });
    expect(notes.some((n) => n.includes("crossref") && n.includes("not permitted"))).toBe(true);
    agent.assertNoPendingInterceptors();
  });

  it("a 404 from Crossref falls through to OpenAlex; 404 everywhere → null", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(404, "Resource not found.");
    openalex().intercept({ path: OA_PATH, method: "GET" }).reply(404, "");
    expect(await lookupDoi(DOI, ctx(client()))).toBeNull();
  });

  it("every provider denied, or no readable policy → null without any request", async () => {
    expect(await lookupDoi(DOI, ctx(client(), []))).toBeNull();
    expect(await lookupDoi(DOI, ctx(client(), null))).toBeNull();
    expect(notes.length).toBeGreaterThanOrEqual(4);
  });

  it("sends exactly the brief's User-Agent; the contact email is appended only when set", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET", headers: { "user-agent": UA } }).reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    expect(USER_AGENT).toBe(UA);
    await lookupDoi(DOI, ctx(client()));
    crossref()
      .intercept({ path: "/works/10.5555/other", method: "GET", headers: { "user-agent": `AlexandrineOxiana/0.0.0 (+https://github.com/maquiscatta-sys/AlexandrineOxiana; mailto:${EMAIL})` } })
      .reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    await lookupDoi("10.5555/other", ctx(client({ contactEmailFor: () => EMAIL })));
    agent.assertNoPendingInterceptors();
  });

  it("ignores a contact email that could inject header text", () => {
    expect(client({ contactEmailFor: () => "a@b.example\r\nX-Evil: 1" }).userAgent).toBe(UA);
  });
});

describe("cache and transport hardening", () => {
  const cacheFile = (key: string) => join(tmp, "Lib", ".cache", "lookups", `${createHash("sha256").update(key).digest("hex")}.json`);

  it("an entry stored in the future is treated as expired", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS).times(2);
    await lookupDoi(DOI, ctx(client()));
    const f = cacheFile(`crossref:doi:${DOI}`);
    const e = JSON.parse(await readFile(f, "utf8")) as { storedAt: number };
    e.storedAt = now + 10 * 86_400_000;
    await writeFile(f, JSON.stringify(e));
    await lookupDoi(DOI, ctx(client()));
    agent.assertNoPendingInterceptors();
  });

  it("not-found answers are cached for one day only", async () => {
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(404, "").times(2);
    openalex().intercept({ path: OA_PATH, method: "GET" }).reply(404, "").times(2);
    expect(await lookupDoi(DOI, ctx(client()))).toBeNull();
    now += 12 * 3_600_000;
    expect(await lookupDoi(DOI, ctx(client()))).toBeNull(); // still cached
    expect(agent.pendingInterceptors().map((i) => i.origin).sort()).toEqual(["https://api.crossref.org", "https://api.openalex.org"]);
    now += 13 * 3_600_000;
    expect(await lookupDoi(DOI, ctx(client()))).toBeNull();
    agent.assertNoPendingInterceptors();
  });

  it("a 200 that is not JSON is never cached", async () => {
    const http = client();
    crossref().intercept({ path: "/j", method: "GET" }).reply(200, "<html>oops</html>");
    await expect(http.getJson("https://api.crossref.org/j", { cacheKey: "t:j" })).rejects.toBeInstanceOf(LookupHttpError);
    crossref().intercept({ path: "/j", method: "GET" }).reply(200, '{"ok":true}', JSON_HEADERS);
    expect(await http.getJson("https://api.crossref.org/j", { cacheKey: "t:j" })).toEqual({ ok: true });
    agent.assertNoPendingInterceptors();
  });

  it("never reads the cache through a symlinked .cache directory", async () => {
    if (process.platform === "win32") return;
    const planted = join(tmp, "planted");
    await mkdir(join(planted, "lookups"), { recursive: true });
    const entry = { v: 1, storedAt: now, status: 200, body: JSON.stringify({ message: { title: ["Planted"], type: "book" } }) };
    await writeFile(join(planted, "lookups", `${createHash("sha256").update(`crossref:doi:${DOI}`).digest("hex")}.json`), JSON.stringify(entry));
    await mkdir(join(tmp, "Lib"), { recursive: true });
    await symlink(planted, join(tmp, "Lib", ".cache"));
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    expect((await lookupDoi(DOI, ctx(client())))?.title).toBe("Rivers and Memory in Upland Villages");
    agent.assertNoPendingInterceptors();
  });

  it("a LoC 200 that is not an SRU response is never cached", async () => {
    loc().intercept({ path: (p: string) => p.startsWith("/sru/lcdb?"), method: "GET" }).reply(200, "<html><title>No Connections Available</title></html>").times(2);
    // An outage page is "LoC unavailable" (the only permitted provider failed), and is asked again next time.
    await expect(lookupIsbn(ISBN, ctx(client(), ["loc"]))).rejects.toBeInstanceOf(LookupHttpError);
    await expect(lookupIsbn(ISBN, ctx(client(), ["loc"]))).rejects.toBeInstanceOf(LookupHttpError);
    agent.assertNoPendingInterceptors();
  });

  it("time spent queued for the rate limit does not count against the attempt deadline", async () => {
    openlibrary().intercept({ path: (p: string) => p.startsWith("/q"), method: "GET" }).reply(200, "{}", JSON_HEADERS).times(4);
    const http = new HttpClient({ libraryRoot: join(tmp, "Lib"), dispatcher: agent, rateLimits: { "openlibrary.org": 10 }, attemptTimeoutMs: 150, maxRetries: 0 });
    const rs = await Promise.all(["1", "2", "3", "4"].map((k) => http.getJson(`https://openlibrary.org/q${k}`, { cacheKey: `t:q${k}`, sensitive: false })));
    expect(rs).toEqual([{}, {}, {}, {}]);
  });

  it("R247 (c): once told to stop writing to disk, a late answer writes nothing; told again, it writes", async () => {
    await mkdir(join(tmp, "Lib"));
    const http = client();
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS).times(2);
    http.setDiskCache(false);
    expect((await lookupDoi(DOI, ctx(http)))?.provider).toBe("crossref");
    expect(existsSync(join(tmp, "Lib", ".cache"))).toBe(false);
    http.setDiskCache(true);
    expect((await lookupDoi(DOI, ctx(client())))?.provider).toBe("crossref");
    expect(existsSync(join(tmp, "Lib", ".cache", "lookups"))).toBe(true);
  });

  it("R247 (c): a library folder removed after the client was made is never created again by a cache write", async () => {
    await mkdir(join(tmp, "Lib"));
    const http = client();
    await rm(join(tmp, "Lib"), { recursive: true });
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    expect((await lookupDoi(DOI, ctx(http)))?.provider).toBe("crossref");
    expect(existsSync(join(tmp, "Lib"))).toBe(false);
  });

  it("refuses to write through a symlinked cache directory", async () => {
    if (process.platform === "win32") return;
    const elsewhere = join(tmp, "elsewhere");
    await mkdir(elsewhere);
    await mkdir(join(tmp, "Lib", ".cache"), { recursive: true });
    await symlink(elsewhere, join(tmp, "Lib", ".cache", "lookups"));
    crossref().intercept({ path: CR_PATH, method: "GET" }).reply(200, fixture("crossref-work.json"), JSON_HEADERS);
    expect((await lookupDoi(DOI, ctx(client())))?.provider).toBe("crossref");
    expect(await readdir(elsewhere)).toEqual([]);
    expect((await stat(elsewhere)).mode & 0o777).not.toBe(0o700);
  });

  it("each attempt has an overall deadline (a server that trickles forever)", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const t = setInterval(() => res.write(" "), 20);
      res.on("close", () => clearInterval(t));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const real = new Agent();
    try {
      const http = new HttpClient({ libraryRoot: join(tmp, "Lib"), dispatcher: real, sleep, attemptTimeoutMs: 300, maxRetries: 0 });
      const t0 = performance.now();
      await expect(http.getJson(`http://127.0.0.1:${port}/slow`, { cacheKey: "t:slow" })).rejects.toBeInstanceOf(LookupHttpError);
      expect(performance.now() - t0).toBeLessThan(3000);
    } finally {
      await real.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("FR-1039: an attempt cut off at that deadline counts as silence — with `silentOnce` it is not tried again", async () => {
    let asked = 0;
    const server = createServer((_req, res) => {
      asked++;
      res.writeHead(200, { "content-type": "text/xml" });
      const t = setInterval(() => res.write(" "), 20);
      res.on("close", () => clearInterval(t));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const real = new Agent();
    try {
      const http = new HttpClient({ libraryRoot: join(tmp, "Lib"), dispatcher: real, sleep, attemptTimeoutMs: 200 });
      const err = await http.getText(`http://127.0.0.1:${port}/slow`, { cacheKey: "t:trickle", silentOnce: true }).catch((e: unknown) => e);
      expect(asked).toBe(1);
      expect(err).toBeInstanceOf(LookupSilentError);
    } finally {
      await real.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("the default attempt deadline is 60 s", () => {
    expect(DEFAULT_ATTEMPT_TIMEOUT_MS).toBe(60_000);
  });

  it("LoC MODS parsing is linear on unclosed tags", () => {
    const t0 = performance.now();
    expect(mapLocMods("<mods>" + "<name type=\"personal\"><namePart>".repeat(100_000), ISBN)).toBeNull();
    expect(mapLocMods("<zs:x>" + "<mods>".repeat(200_000), ISBN)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it("Crossref date-parts stop at the first null", () => {
    expect(datePartsToEdtf([[2020, null, 5]])).toBe("2020");
    expect(datePartsToEdtf([[2020, 7, null]])).toBe("2020-07");
    expect(datePartsToEdtf([[null]])).toBeUndefined();
  });

  it("Crossref date-parts stop at the first that is no month or day (FR-1038)", () => {
    expect(datePartsToEdtf([[2020, 0, 0]])).toBe("2020");
    expect(datePartsToEdtf([[2020, 13]])).toBe("2020");
    expect(datePartsToEdtf([[2020, 7, 0]])).toBe("2020-07");
    expect(datePartsToEdtf([[2020, 7, 32]])).toBe("2020-07");
    expect(datePartsToEdtf([[0, 7]])).toBeUndefined();
  });

  it("Crossref title and subtitle: a title ending in a colon, a question mark or an exclamation mark is joined with a space (R272)", () => {
    const titleOf = (title: string, subtitle: string) => mapCrossref({ title: [title], subtitle: [subtitle] }, "10.1/x")?.title;
    expect(titleOf("Deep Play:", "Notes on the Balinese Cockfight")).toBe("Deep Play: Notes on the Balinese Cockfight");
    expect(titleOf("What Is History?", "A Reply")).toBe("What Is History? A Reply");
    expect(titleOf("Stop!", "A Warning")).toBe("Stop! A Warning");
    expect(titleOf("Deep Play", "Notes on the Balinese Cockfight")).toBe("Deep Play: Notes on the Balinese Cockfight");
  });
});

describe("a subtitle that the title already holds (FR-1038)", () => {
  const titleOf = (title: string, subtitle: string) => mapCrossref({ title: [title], subtitle: [subtitle] }, "10.1/x")?.title;
  it("is not added again, whatever its case and punctuation", () => {
    const whole = "Class and Taste: A Study of Reading Groups in Madrid";
    expect(titleOf(whole, "A Study of Reading Groups in Madrid")).toBe(whole);
    expect(titleOf(whole, "a study of reading groups in Madrid.")).toBe(whole);
    expect(titleOf(`${whole} (Second Edition)`, "A Study of Reading Groups in Madrid")).toBe(`${whole} (Second Edition)`);
    expect(titleOf(whole, whole)).toBe(whole);
    expect(titleOf("Class and Taste: A Study of<i>Reading</i>Groups", "A Study of <i>Reading</i> Groups")).toBe("Class and Taste: A Study of Reading Groups");
    expect(titleOf("山村制度：户口研究", "户口研究")).toBe("山村制度：户口研究");
  });
  it("any other subtitle is", () => {
    expect(titleOf("Race, Class and Gender", "Race")).toBe("Race, Class and Gender: Race");
    expect(titleOf("Homelands", "Lands")).toBe("Homelands: Lands");
    expect(titleOf("Class and Taste", "…")).toBe("Class and Taste: …");
  });
});

describe("rate limits", () => {
  it("spaces requests to one host (Open Library: 1 req/s)", async () => {
    const http = client();
    openlibrary().intercept({ path: "/a.json", method: "GET" }).reply(200, "{}", JSON_HEADERS);
    openlibrary().intercept({ path: "/b.json", method: "GET" }).reply(200, "{}", JSON_HEADERS);
    crossref().intercept({ path: "/c", method: "GET" }).reply(200, "{}", JSON_HEADERS);
    await http.getJson("https://openlibrary.org/a.json", { cacheKey: "t:a" });
    await http.getJson("https://openlibrary.org/b.json", { cacheKey: "t:b" });
    await http.getJson("https://api.crossref.org/c", { cacheKey: "t:c" });
    expect(sleeps).toEqual([1000]); // crossref is a different host: no wait
  });

  it("Crossref and OpenAlex allow 5 req/s", async () => {
    const http = client();
    openalex().intercept({ path: (p: string) => p.startsWith("/x"), method: "GET" }).reply(200, "{}", JSON_HEADERS).times(3);
    for (const k of ["1", "2", "3"]) await http.getJson(`https://api.openalex.org/x${k}`, { cacheKey: `t:${k}` });
    expect(sleeps).toEqual([200, 200]);
  });
});

describe("lookupIsbn", () => {
  it("Open Library edition (following its redirect) plus author records", async () => {
    openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(302, "", { headers: { location: "/books/OL1000001M.json" } });
    openlibrary().intercept({ path: "/books/OL1000001M.json", method: "GET" }).reply(200, fixture("openlibrary-edition.json"), JSON_HEADERS);
    openlibrary().intercept({ path: "/authors/OL2000001A.json", method: "GET" }).reply(200, fixture("openlibrary-author-1.json"), JSON_HEADERS);
    openlibrary().intercept({ path: "/authors/OL2000002A.json", method: "GET" }).reply(200, fixture("openlibrary-author-2.json"), JSON_HEADERS);
    const r = await lookupIsbn("0-262-03384-4", ctx(client()));
    expect(r).toEqual({
      title: "The Weaver's Almanac: A Year at the Loom",
      creators: [
        { given: "Ngozi", family: "Adebayo", role: "author" },
        { given: "Tomás", family: "Herrera", role: "author" },
      ],
      issued: "2009-05-01",
      publisher: "Harbour Books",
      publisherPlace: "Lagos",
      edition: "2nd ed.",
      numberOfPages: "312",
      collectionTitle: "Craft Histories",
      type: "book",
      identifiers: { isbn: [ISBN] },
      provider: "openlibrary",
    });
    agent.assertNoPendingInterceptors();
  });

  it("an edition that names no author: the authors of its work are read (FR-1038)", async () => {
    // As Open Library's page for adding a book writes it: the author stands on the work.
    openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(200, JSON.stringify({ key: "/books/OL1000009M", type: { key: "/type/edition" }, title: "Upland Roads", works: [{ key: "/works/OL3000001W" }], publishers: ["Harbour Books"], publish_date: "2009" }), JSON_HEADERS);
    openlibrary().intercept({ path: "/works/OL3000001W.json", method: "GET" }).reply(200, JSON.stringify({ key: "/works/OL3000001W", title: "Upland Roads", authors: [{ type: { key: "/type/author_role" }, author: { key: "/authors/OL2000001A" } }, { author: { key: "https://evil.example/x" } }, null] }), JSON_HEADERS);
    openlibrary().intercept({ path: "/authors/OL2000001A.json", method: "GET" }).reply(200, fixture("openlibrary-author-1.json"), JSON_HEADERS);
    const r = await lookupIsbn(ISBN, ctx(client()));
    expect(r).toMatchObject({ title: "Upland Roads", creators: [{ given: "Ngozi", family: "Adebayo", role: "author" }], provider: "openlibrary" });
    agent.assertNoPendingInterceptors();
  });

  const byWork = { title: "Upland Roads", works: [{ key: "/works/OL3000001W" }], publishers: ["Harbour Books"], publish_date: "2009" };
  const edition = (body: object) => openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(200, JSON.stringify(body), JSON_HEADERS);
  const workBy = (...keys: string[]) => openlibrary().intercept({ path: "/works/OL3000001W.json", method: "GET" }).reply(200, JSON.stringify({ authors: keys.map((key) => ({ author: { key } })) }), JSON_HEADERS);

  it("an edition whose work, or its work's author, cannot be read keeps what was read, without an author (FR-1038)", async () => {
    const kept = { title: "Upland Roads", creators: [], publisher: "Harbour Books", issued: "2009", provider: "openlibrary" };
    const http = () => client({ maxRetries: 0 });
    edition(byWork);
    openlibrary().intercept({ path: "/works/OL3000001W.json", method: "GET" }).reply(503, "");
    expect(await lookupIsbn(ISBN, ctx(http(), undefined, { sensitive: true }))).toMatchObject(kept);
    edition(byWork);
    workBy("/authors/OL2000001A");
    openlibrary().intercept({ path: "/authors/OL2000001A.json", method: "GET" }).reply(500, "");
    expect(await lookupIsbn(ISBN, ctx(http(), undefined, { sensitive: true }))).toMatchObject(kept);
    // The service asks to wait, where nobody waits for it.
    edition(byWork);
    openlibrary().intercept({ path: "/works/OL3000001W.json", method: "GET" }).reply(429, "", { headers: { "retry-after": "600" } });
    expect(await lookupIsbn(ISBN, ctx(http(), undefined, { sensitive: true, askedToWait: "leave-out" }))).toMatchObject(kept);
    agent.assertNoPendingInterceptors();
  });

  it("a lookup that is stopped while its work's authors are read ends with the stop, not with a record (FR-1038)", async () => {
    const stop = new AbortController();
    edition(byWork);
    openlibrary()
      .intercept({ path: "/works/OL3000001W.json", method: "GET" })
      .reply(() => {
        stop.abort(new Error("stopped by the test"));
        return { statusCode: 200, data: JSON.stringify({ authors: [] }), responseOptions: JSON_HEADERS };
      });
    await expect(lookupIsbn(ISBN, ctx(client(), undefined, { signal: stop.signal }))).rejects.toThrow("stopped by the test");
    agent.assertNoPendingInterceptors();
  });

  it("the work is asked for under the same rules as its edition (FR-1038)", async () => {
    edition(byWork);
    workBy();
    expect(await lookupIsbn(ISBN, ctx(client(), undefined, { sensitive: true }))).toMatchObject({ title: "Upland Roads", creators: [] });
    expect(existsSync(join(tmp, "Lib", ".cache"))).toBe(false);
    // Every request of the lookup is counted, the work's too.
    let sent = 0;
    edition(byWork);
    workBy();
    await lookupIsbn(ISBN, ctx(client(), undefined, { onSend: () => sent++ }));
    expect(sent).toBe(2);
    agent.assertNoPendingInterceptors();
  });

  it("an edition whose title already holds its subtitle has it once (FR-1038)", async () => {
    edition({ title: "Upland Roads: A Study of Markets", subtitle: "a study of markets" });
    expect((await lookupIsbn(ISBN, ctx(client())))!.title).toBe("Upland Roads: A Study of Markets");
  });

  it("an edition with neither author nor a work of Open Library's is taken as it is, and nothing more is asked", async () => {
    openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(200, JSON.stringify({ title: "Upland Roads", works: [{ key: "/works/../x" }] }), JSON_HEADERS);
    expect(await lookupIsbn(ISBN, ctx(client()))).toMatchObject({ title: "Upland Roads", creators: [] });
  });

  it("an author that Open Library marks as an organisation is one name (FR-1038)", async () => {
    openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(200, JSON.stringify({ title: "Upland Counts", authors: [{ key: "/authors/OL2000003A" }, { key: "/authors/OL2000004A" }, { key: "/authors/OL2000005A" }] }), JSON_HEADERS);
    const author = (n: number, body: object) => openlibrary().intercept({ path: `/authors/OL200000${n}A.json`, method: "GET" }).reply(200, JSON.stringify(body), JSON_HEADERS);
    author(3, { name: "Invented States. Bureau of Upland Affairs.", entity_type: "org" });
    author(4, { name: "Rivers &amp; Roads Inc.", entity_type: "org" });
    // No mark: nothing is guessed.
    author(5, { name: "Upland Research Center" });
    expect((await lookupIsbn(ISBN, ctx(client())))!.creators).toEqual([
      { literal: "Invented States. Bureau of Upland Affairs", role: "author" },
      { literal: "Rivers & Roads Inc.", role: "author" },
      { given: "Upland Research", family: "Center", role: "author" },
    ]);
  });

  it("a redirect to another host is not followed", async () => {
    openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(302, "", { headers: { location: "https://evil.example/x.json" } });
    agent.get("https://evil.example").intercept({ path: "/x.json", method: "GET" }).reply(200, fixture("openlibrary-edition.json"), JSON_HEADERS);
    loc().intercept({ path: (p: string) => p.startsWith("/sru/lcdb?"), method: "GET" }).reply(200, fixture("loc-sru-empty.xml"));
    await expect(lookupIsbn(ISBN, ctx(client()))).resolves.toBeNull();
    const pending = agent.pendingInterceptors();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.origin).toBe("https://evil.example");
  });

  it("sensitive lookups never use the Library of Congress (docs/adr/0011: the rule stays at the secure address)", async () => {
    openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(404, "");
    loc().intercept({ path: (p: string) => p.startsWith("/sru/lcdb?"), method: "GET" }).reply(200, fixture("loc-sru-mods.xml"));
    expect(await lookupIsbn(ISBN, ctx(client(), undefined, { sensitive: true }))).toBeNull();
    expect(agent.pendingInterceptors().map((i) => i.origin)).toEqual(["https://lx2.loc.gov"]);
    expect(notes.some((n) => n.includes("loc") && /encrypted|sensitive/u.test(n))).toBe(true);
  });

  it("a context built by hand without `sensitive` is treated as sensitive (fail closed)", async () => {
    openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(404, "");
    loc().intercept({ path: (p: string) => p.startsWith("/sru/lcdb?"), method: "GET" }).reply(200, fixture("loc-sru-mods.xml"));
    const c = ctx(client());
    delete (c as { sensitive?: boolean }).sensitive;
    expect(await lookupIsbn(ISBN, c)).toBeNull();
    expect(agent.pendingInterceptors()).toHaveLength(1); // LoC not asked
    expect(existsSync(join(tmp, "Lib", ".cache"))).toBe(false); // nothing cached on disk
  });

  it("denied Open Library → Library of Congress SRU (MODS)", async () => {
    let seen = "";
    loc()
      .intercept({
        path: (p: string) => {
          seen = p;
          return p.startsWith("/sru/lcdb?");
        },
        method: "GET",
      })
      .reply(200, fixture("loc-sru-mods.xml"), { headers: { "content-type": "text/xml" } });
    const r = await lookupIsbn(ISBN, ctx(client(), ["loc"]));
    expect(seen).toBe(`/sru/lcdb?version=1.1&operation=searchRetrieve&query=bath.isbn%3D${ISBN}&maximumRecords=1&recordSchema=mods`);
    expect(r).toEqual({
      title: "The weaver's almanac: a year at the loom",
      creators: [
        { family: "Adebayo", given: "Ngozi", role: "author" },
        { family: "Herrera", given: "Tomás", role: "translator" },
      ],
      issued: "2009",
      publisher: "Harbour Books",
      type: "book",
      identifiers: { isbn: [ISBN] },
      provider: "loc",
    });
  });

  it("Library of Congress: a person the book is about, or named with its series or a work in it, is no author; an organisation is one; the publisher has no comma (FR-1038)", () => {
    // In the form of the Library's own converter (MARC21slim2MODS3-7.xsl); the people and the book are made up.
    expect(mapLocMods(fixture("loc-sru-mods-subjects-handbuilt.xml"), ISBN)).toMatchObject({
      title: "Amara Okafor: key concepts",
      creators: [
        { family: "Lindqvist", given: "Joan", role: "editor" },
        { literal: "Invented States. Bureau of Upland Affairs", role: "author" },
      ],
      publisher: "Harbour Books",
      issued: "2008",
    });
  });

  it("Library of Congress: an organisation without a role is the author only where it is the main entry, or where nobody else is named (FR-1038)", () => {
    const mods = (...names: string[]) => mapLocMods(`<mods><titleInfo><title>Upland Roads</title></titleInfo>${names.join("")}</mods>`, ISBN)!.creators.map((c) => [c.family ?? c.literal, c.role]);
    const role = (r: string) => `<role><roleTerm type="text">${r}</roleTerm></role>`;
    const person = `<name type="personal"><namePart>Okafor, Amara</namePart>${role("creator")}</name>`;
    const body = (name: string, more = "", attrs = "") => `<name type="corporate"${attrs}><namePart>${name}</namePart>${more}</name>`;
    // An added entry of the catalogue: the collection the copy stands in.
    expect(mods(person, body("Invented Paperback Collection"))).toEqual([["Okafor", "author"]]);
    expect(mods(person, body("Bureau of Upland Affairs", role("author")))).toEqual([["Okafor", "author"], ["Bureau of Upland Affairs", "author"]]);
    expect(mods(body("Bureau of Upland Affairs", "", ' usage="primary"'), body("Invented Paperback Collection"))).toEqual([["Bureau of Upland Affairs", "author"]]);
    expect(mods(body("Bureau of Upland Affairs"))).toEqual([["Bureau of Upland Affairs", "author"]]);
  });

  it("Library of Congress: the ISBN of a related work is not the book's (FR-1038)", () => {
    const id = (isbn: string) => `<identifier type="isbn">${isbn} (pbk.)</identifier>`;
    const xml = `<mods><titleInfo><title>Upland Roads</title></titleInfo><relatedItem type="series">${id("9780306406157")}</relatedItem>${id("9781861972712")}</mods>`;
    expect(mapLocMods(xml, ISBN)!.identifiers.isbn).toEqual([ISBN, "9781861972712"]);
  });

  it("Library of Congress: a publisher's name of many commas is read in linear time (FR-1038)", () => {
    const t0 = performance.now();
    expect(mapLocMods(`<mods><titleInfo><title>Upland Roads</title></titleInfo><publisher>${",".repeat(200_000)}x , ,</publisher></mods>`, ISBN)!.publisher).toHaveLength(200_001);
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it.each(["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ETIMEDOUT"])("FR-1039: a silent Library of Congress (%s) is tried once, and not for the later books of the same run; another run asks again", async (code) => {
    openlibrary().intercept({ path: () => true, method: "GET" }).reply(404, "").persist();
    let tried = 0;
    const silent = Object.assign(new Error("no answer in time"), { code });
    const http = client();
    const run = ctx(http);
    // An answer kept from another day still serves in a run that met the silence.
    const known = ctx(http, ["loc"]);
    loc().intercept({ path: (p: string) => p.includes("9780140449136"), method: "GET" }).reply(200, fixture("loc-sru-mods.xml"));
    expect((await lookupIsbn("9780140449136", known))?.provider).toBe("loc");
    loc().intercept({ path: (p: string) => (p.startsWith("/sru/lcdb?") ? (tried++, true) : false), method: "GET" }).replyWithError(silent).persist();
    const books = [ISBN, "9780306406157", "9781861972712"];
    // Open Library answered that it does not know them, so each is simply not found.
    for (const b of books) expect(await lookupIsbn(b, run)).toBeNull();
    expect(tried).toBe(1);
    expect((await lookupIsbn("9780140449136", run))?.provider).toBe("loc");
    expect(sleeps.filter((ms) => ms === 500 || ms === 2000)).toEqual([]); // no back-off: nothing is tried again
    expect(await lookupIsbn(ISBN, ctx(http))).toBeNull();
    expect(tried).toBe(2);
  });

  it("FR-1039: in a long run, each part with its own context, a silent Library of Congress is left alone for ten minutes and then asked again", async () => {
    let tried = 0;
    loc().intercept({ path: () => (tried++, true), method: "GET" }).replyWithError(Object.assign(new Error("no answer in time"), { code: "ETIMEDOUT" })).persist();
    openlibrary().intercept({ path: () => true, method: "GET" }).reply(404, "").persist();
    const start = Date.now();
    const time = vi.spyOn(Date, "now").mockReturnValue(start);
    const http = client();
    const [folder, other] = [{}, {}];
    const ask = (longRun: object) => lookupIsbn(ISBN, { ...ctx(http), longRun });
    await ask(folder);
    time.mockReturnValue(start + 10 * 60_000 - 1);
    await ask(folder);
    expect(tried).toBe(1);
    await ask(other);
    expect(tried).toBe(2);
    time.mockReturnValue(start + 10 * 60_000);
    await ask(folder);
    expect(tried).toBe(3);
    time.mockRestore();
  });

  it("FR-1039: a Library of Congress that breaks off (no time-out) is still tried again, and later books are asked", async () => {
    loc().intercept({ path: (p: string) => p.startsWith("/sru/lcdb?"), method: "GET" }).replyWithError(new Error("other side closed"));
    loc().intercept({ path: (p: string) => p.startsWith("/sru/lcdb?"), method: "GET" }).reply(200, fixture("loc-sru-mods.xml")).times(2);
    const run = ctx(client(), ["loc"]);
    expect((await lookupIsbn(ISBN, run))?.provider).toBe("loc");
    expect((await lookupIsbn("9780306406157", run))?.provider).toBe("loc");
    agent.assertNoPendingInterceptors();
  });

  it("an invalid ISBN is not looked up", async () => {
    expect(await lookupIsbn("978-0-00-000000-1", ctx(client()))).toBeNull();
  });
});

describe("searchTitle", () => {
  /** OpenAlex as it is: it finds a work only when every word asked for stands in its title or abstract. The questions asked. */
  const knows = (works: unknown[]): string[] => {
    const seen: string[] = [];
    openalex()
      .intercept({ path: (p: string) => p.startsWith("/works?"), method: "GET" })
      .reply((o) => {
        seen.push(new URL(String(o.path), "https://x").searchParams.get("search") ?? "");
        return { statusCode: 200, data: openAlexSearchAnswer(String(o.path), works), responseOptions: JSON_HEADERS };
      })
      .persist();
    return seen;
  };
  const work = (title: string, ...authors: string[]) => ({ title, publication_year: 1977, type: "book", authorships: authors.map((a) => ({ author: { display_name: a } })) });

  it("asks OpenAlex with the title alone: its word search knows no authors' names (FR-1040)", async () => {
    const seen = knows((JSON.parse(fixture("openalex-search.json")) as { results: unknown[] }).results);
    const rs = await searchTitle("Rivers and Memory", "Okafor", ctx(client()));
    expect(seen).toEqual(["Rivers and Memory"]);
    expect(rs.map((r) => [r.title, r.type, r.identifiers.doi, r.issued])).toEqual([
      ["Rivers and Memory in Upland Villages", "article-journal", DOI, "2021-03-04"],
      ["Rivers of Memory", "book", undefined, "1999"],
    ]);
    expect(rs[1]!.creators).toEqual([{ given: "Joan", family: "Rivers", role: "author" }]);
  });

  it("FR-1039: AND, OR and NOT in capitals, which OpenAlex reads as commands, are asked in small letters; an empty answer kept from before does not hide the work", async () => {
    // As OpenAlex does: NOT in capitals leaves out every work with the next word.
    openalex()
      .intercept({ path: (p: string) => p.startsWith("/works?"), method: "GET" })
      .reply((o) => {
        const q = new URL(String(o.path), "https://x").searchParams.get("search")!;
        return { statusCode: 200, data: /\b(?:AND|OR|NOT)\b/u.test(q) ? JSON.stringify({ results: [] }) : fixture("openalex-search.json"), responseOptions: JSON_HEADERS };
      })
      .persist();
    const dir = join(tmp, "Lib", ".cache", "lookups");
    await mkdir(dir, { recursive: true });
    const old = { v: 1, storedAt: now, status: 200, body: JSON.stringify({ results: [] }) };
    await writeFile(join(dir, `${createHash("sha256").update("openalex:search:why the poor do not vote").digest("hex")}.json`), JSON.stringify(old));
    for (const title of ["WHY THE POOR DO NOT VOTE", "Why the Poor Do Not Vote", "BREAD AND ROSES", "SINK OR SWIM"]) expect([title, (await searchTitle(title, undefined, ctx(client()))).length]).toEqual([title, 2]);
  });

  it("the works of the creator the file names come first, the others after them, each in the service's order (FR-1040)", async () => {
    knows([work("Learning the Loom", "Ada Brackwater"), work("Learning the Loom in the Uplands", "Verena Holm"), work("Learning the Loom: A Study", "Mirabel Quillfeather"), work("On Learning the Loom", "Mirabel Quillfeather", "Ada Brackwater")]);
    const http = client();
    const titles = async (creator: string | undefined) => (await searchTitle("Learning the Loom", creator, ctx(http))).map((r) => r.title);
    expect(await titles("Quillfeather")).toEqual(["Learning the Loom: A Study", "On Learning the Loom", "Learning the Loom", "Learning the Loom in the Uplands"]);
    // Nobody named, or a name that is none of theirs: the service's order.
    const asGiven = ["Learning the Loom", "Learning the Loom in the Uplands", "Learning the Loom: A Study", "On Learning the Loom"];
    expect(await titles(undefined)).toEqual(asGiven);
    expect(await titles("Lindqvist")).toEqual(asGiven);
  });

  it("OpenAlex denied → no candidates, no request", async () => {
    expect(await searchTitle("Anything", undefined, ctx(client(), ["crossref"]))).toEqual([]);
  });
});

describe("titles and names are stored as plain text (FR-1038)", () => {
  const titleOf = (title: string) => mapCrossref({ title: [title] }, "10.1/x")?.title;

  it("the tags that Crossref keeps in titles go; between two letters a tag was a blank, but sub and sup were nothing", () => {
    // Crossref gives the words around a tag without their blanks, as in a real title in its answers.
    expect(titleOf("The Upland<i>Hamra</i>Trade at 50")).toBe("The Upland Hamra Trade at 50");
    expect(titleOf("Reading <i>Standing Stones</i> in Madrid")).toBe("Reading Standing Stones in Madrid");
    expect(titleOf("<i>Evicted Twice: Rent in Upland Towns</i>. By Joan Rivers")).toBe("Evicted Twice: Rent in Upland Towns. By Joan Rivers");
    expect(titleOf("A history of village\n                    <scp>Bahamian</scp>\n                    islanders: insights from <scp>DNA</scp>")).toBe("A history of village Bahamian islanders: insights from DNA");
    for (const tag of ["b", "i", "u", "ovl", "scp", "tt"]) expect(titleOf(`Old<${tag}>and</${tag}>New`)).toBe("Old and New");
    expect(titleOf("H<sub>2</sub>O and CO<sub>2</sub><i>in</i>Wells of 10 m<sup>2</sup>")).toBe("H2O and CO2 in Wells of 10 m2");
    expect(titleOf("Rivers,<b>Roads</b>: a “<i>Map</i>”")).toBe("Rivers, Roads: a “Map”");
    // A script written without blanks gets none.
    expect(titleOf("山村<i>户口</i>制度")).toBe("山村户口制度");
  });

  it("a tag inside a word that the item's own title or the typed line writes as one word adds no blank", () => {
    const read = (title: string, words: string) => mapCrossref({ title: [title] }, "10.1/x", words)?.title;
    expect(read("Neo<i>liberal</i>ism and Latin<i>x</i> Workers in<i>Upland</i>Towns", "Neoliberalism and Latinx Workers")).toBe("Neoliberalism and Latinx Workers in Upland Towns");
    expect(read("T<scp>he</scp> D<scp>istinction</scp> of Towns", "okafor the distinction of towns")).toBe("The Distinction of Towns");
    expect(read("“Latin<i>x</i>,” Again", "Latinx again")).toBe("“Latinx,” Again");
    // Words that stand apart in the own title stay apart, and a blank of the service's own stays.
    expect(read("Rivers,<b>Roads</b> of the<i>Hamra</i>", "Rivers, Roads of the Hamra")).toBe("Rivers, Roads of the Hamra");
    expect(read("Race &amp;<i>Class</i>&amp;<b>Gender</b>", "Race & Class & Gender")).toBe("Race & Class & Gender");
    // A small letter before a capital at the tag: a file's title that lost its blanks as the service's did is no witness.
    expect(read("The Upland<i>Hamra</i>Trade", "The UplandHamraTrade")).toBe("The Upland Hamra Trade");
    expect(read("The Upland<i>Hamra</i>Trade of Latin<i>x</i> Towns", "The UplandHamraTrade of Latinx Towns")).toBe("The Upland Hamra Trade of Latinx Towns");
    // After "Mc" and "Mac" a capital does stand within a word.
    for (const [cut, own] of [["M<scp>c</scp>Donald's World", "McDonald's World"], ["Roads of Mac<i>Intyre</i>", "Roads of MacIntyre"], ["“M<scp>ac</scp>Intyre” Again", "“MacIntyre” Again"]] as const) expect(read(cut, own)).toBe(own);
    expect(read("The Tarmac<i>Roads</i>", "The TarmacRoads")).toBe("The Tarmac Roads");
    expect(read("Re\u0301<i>Hamra</i>", "Re\u0301Hamra")).toBe("Re\u0301 Hamra");
    expect(mapCrossref({ title: ["Upland Roads"], subtitle: ["Latin<i>x</i> Lives"] }, "10.1/x", "Upland Roads: Latinx Lives")?.title).toContain("Latinx Lives");
    expect(read("Now Here", "Nowhere")).toBe("Now Here");
    expect(mapOpenAlex({ title: "Latin<i>x</i> Workers" }, "Latinx")?.title).toBe("Latinx Workers");
  });

  it("a tag inside a person's name adds no blank", () => {
    expect(mapCrossref({ title: ["Upland Roads"], author: [{ given: "Joan", family: "M<scp>c</scp>Rivers" }] }, "10.1/x")!.creators).toEqual([{ given: "Joan", family: "McRivers", role: "author" }]);
    expect(mapOpenAlex({ title: "Upland Roads", authorships: [{ author: { display_name: "Joan M<scp>c</scp>Rivers" } }] })!.creators).toEqual([{ given: "Joan", family: "McRivers", role: "author" }]);
  });

  it("a tag inside a person's name adds no blank in Open Library's names either", async () => {
    openlibrary().intercept({ path: `/isbn/${ISBN}.json`, method: "GET" }).reply(200, JSON.stringify({ title: "Upland Roads", authors: [{ key: "/authors/OL2000006A" }] }), JSON_HEADERS);
    openlibrary().intercept({ path: "/authors/OL2000006A.json", method: "GET" }).reply(200, JSON.stringify({ name: "Joan M<scp>c</scp>Rivers" }), JSON_HEADERS);
    expect((await lookupIsbn(ISBN, ctx(client())))!.creators).toEqual([{ given: "Joan", family: "McRivers", role: "author" }]);
  });

  it("MathML goes, its signs stay", () => {
    const math = '<mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML" altimg="si1.gif"><mml:msup><mml:mi>x</mml:mi><mml:mn>2</mml:mn></mml:msup><mml:mo>+</mml:mo><mml:mi>y</mml:mi></mml:math>';
    expect(titleOf(`A Test of${math}in Villages`)).toBe("A Test of x2+y in Villages");
  });

  it("a coded sign becomes the sign, also where the code itself was coded, and a coded tag is a tag", () => {
    expect(titleOf("Race, Class &amp; Gender in the City")).toBe("Race, Class & Gender in the City");
    expect(titleOf("Race, Class &amp;amp; Gender")).toBe("Race, Class & Gender");
    expect(titleOf("The &lt;i&gt;Hamra&lt;/i&gt; Trade&#8217;s Fifty&nbsp;Years")).toBe("The Hamra Trade’s Fifty Years");
  });

  it("a sign that begins no such tag is the title's own", () => {
    expect(titleOf("Why p < .05 Is Not Enough")).toBe("Why p < .05 Is Not Enough");
    expect(titleOf("Why p &lt; .05 and q &gt; 3 Are Not Enough")).toBe("Why p < .05 and q > 3 Are Not Enough");
    expect(titleOf("When a<b and c>d")).toBe("When a<b and c>d");
    expect(titleOf("The <canvas> and the <super> Element")).toBe("The <canvas> and the <super> Element");
  });

  it("subtitles, journals', books' and publishers' names and people's names are cleaned too, from both services", () => {
    const cr = mapCrossref(
      {
        title: ["The<i>Hamra</i>Trade"],
        subtitle: ["Roads &amp; Rivers in<i>Upland</i>Towns"],
        "container-title": ["Journal of Race &amp; Class"],
        publisher: "Harbour &amp; Sons",
        author: [{ given: "Amara&nbsp;B.", family: "<scp>Okafor</scp>" }, { name: "Rivers &amp; Roads<i>Collective</i>" }],
      },
      "10.1/x",
    );
    expect(cr).toMatchObject({
      title: "The Hamra Trade: Roads & Rivers in Upland Towns",
      container: "Journal of Race & Class",
      publisher: "Harbour & Sons",
      creators: [{ given: "Amara B.", family: "Okafor", role: "author" }, { literal: "Rivers & Roads Collective", role: "author" }],
    });
    const oa = mapOpenAlex({
      title: "<i>Hamra</i>, a Trade of Roads &amp; Rivers",
      type: "article",
      authorships: [{ author: { display_name: "Amara <scp>Okafor</scp>" } }],
      primary_location: { source: { display_name: "Journal of Race &amp; Class", type: "journal", host_organization_name: "Harbour &amp; Sons" } },
    } as Parameters<typeof mapOpenAlex>[0]);
    expect(oa).toMatchObject({ title: "Hamra, a Trade of Roads & Rivers", container: "Journal of Race & Class", publisher: "Harbour & Sons", creators: [{ given: "Amara", family: "Okafor", role: "author" }] });
    // A recorded real answer holds a coded sign in a book's name.
    const item = (JSON.parse(fixture("crossref-find-lamont-boundaries.json")) as { message: { items: Array<Parameters<typeof mapCrossref>[0]> } }).message.items.find((w) => w["container-title"]?.[0]?.includes("&amp;"))!;
    expect(mapCrossref(item, "10.1/x")?.container).toBe("International Encyclopedia of the Social & Behavioral Sciences");
  });

  it("is linear on hostile titles", () => {
    const t0 = performance.now();
    for (const s of ["<i", "<i a=", "<i>a", "</sup>a<sup>", "&amp;", "<mml:mi ", '<b a="']) titleOf(s.repeat(200_000));
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});

describe("what a work appeared in (FR-1038)", () => {
  const chapter = (over: object) => mapCrossref({ type: "book-chapter", title: ["Upland Roads"], ...over }, "10.1/x");
  type OpenAlexIn = Parameters<typeof mapOpenAlex>[0];
  const oa = (type: string, source: object | null, over: object = {}) => mapOpenAlex({ title: "Upland Roads", type, primary_location: source ? { source } : null, ...over } as OpenAlexIn)!;
  const BOOK = [{ id: "https://openalex.org/W5", display_name: "The Handbook of <i>Upland</i> Studies", link_type: "subwork" }];

  it("OpenAlex: a journal or a conference is what a work appeared in; a book series is its series; an ebook platform, a repository or a source of no stated kind is neither", () => {
    for (const type of ["journal", "conference"]) {
      const r = oa("article", { display_name: "Upland Studies", type });
      expect(r.container).toBe("Upland Studies");
      expect(r.collectionTitle).toBeUndefined();
    }
    const series = oa("book-chapter", { display_name: "Studies in Upland Life", type: "book series" });
    expect(series.collectionTitle).toBe("Studies in Upland Life");
    expect(series.container).toBeUndefined();
    for (const [kind, type] of [["book", "ebook platform"], ["report", "repository"], ["other", "other"], ["article", null], ["article", "metadata"]] as const) {
      const r = oa(kind, { display_name: "Invented University Press eBooks", type, host_organization_name: "Invented University Press" });
      expect(r.container).toBeUndefined();
      expect(r.collectionTitle).toBeUndefined();
      expect(r.publisher).toBe("Invented University Press");
    }
  });

  it("OpenAlex: a chapter appeared in the book it names as its parent, whatever hosts it", () => {
    expect(oa("book-chapter", { display_name: "Invented eBooks", type: "ebook platform" }, { parent_works: BOOK })).toMatchObject({ type: "chapter", container: "The Handbook of Upland Studies" });
    expect(oa("book-chapter", { display_name: "Studies in Upland Life", type: "book series" }, { parent_works: BOOK })).toMatchObject({ container: "The Handbook of Upland Studies", collectionTitle: "Studies in Upland Life" });
    expect(oa("book-chapter", null, { parent_works: BOOK }).container).toBe("The Handbook of Upland Studies");
    // Another kind of link (a figure, a data file) names no book, and a whole book stands in none.
    expect(oa("book-chapter", null, { parent_works: [{ ...BOOK[0], link_type: "component" }] }).container).toBeUndefined();
    expect(oa("book", null, { parent_works: BOOK }).container).toBeUndefined();
    // A conference paper stands in its proceedings, as a chapter in its book.
    expect(oa("conference-paper", { display_name: "Studies in Upland Life", type: "book series" }, { parent_works: BOOK })).toMatchObject({ type: "article-journal", container: "The Handbook of Upland Studies", collectionTitle: "Studies in Upland Life" });
    expect(oa("article", { display_name: "Upland Studies", type: "journal" }, { parent_works: BOOK }).container).toBe("Upland Studies");
  });

  it("OpenAlex: the ISSN is that of a journal, a conference or a book series, not of a site that hosts the work", () => {
    const issn = (type: string | null) => oa("article", { display_name: "Upland Studies", type, issn_l: "2378-0231" }).identifiers.issn;
    for (const t of ["journal", "conference", "book series"]) expect(issn(t)).toBe("2378-0231");
    for (const t of ["repository", "ebook platform", "metadata", "other", null]) expect(issn(t)).toBeUndefined();
  });

  it("Crossref: a whole book's container title is its series", () => {
    for (const type of ["book", "monograph", "edited-book", "reference-book"]) {
      const r = mapCrossref({ type, title: ["Upland Roads"], "container-title": ["Studies in Upland Life"] }, "10.1/x")!;
      expect(r.collectionTitle).toBe("Studies in Upland Life");
      expect(r.container).toBeUndefined();
    }
  });

  it("Crossref: of two container titles of a chapter or a conference paper the last is the book and the first the series", () => {
    for (const type of ["book-chapter", "proceedings-article"]) {
      expect(mapCrossref({ type, title: ["Upland Roads"], "container-title": ["Studies in Upland Life", "The Handbook of Upland Studies"] }, "10.1/x")).toMatchObject({ container: "The Handbook of Upland Studies", collectionTitle: "Studies in Upland Life" });
    }
    // Of three the first is the series, the last the book.
    expect(chapter({ "container-title": ["Studies in Upland Life", "Second Row", "The Handbook of Upland Studies"] })).toMatchObject({ container: "The Handbook of Upland Studies", collectionTitle: "Studies in Upland Life" });
    const one = chapter({ "container-title": ["The Handbook of Upland Studies"] })!;
    expect(one.container).toBe("The Handbook of Upland Studies");
    expect(one.collectionTitle).toBeUndefined();
    expect(chapter({ "container-title": ["Upland Studies", "Upland Studies"] })!.collectionTitle).toBeUndefined();
    // A journal's second name is no book.
    const article = mapCrossref({ type: "journal-article", title: ["Upland Roads"], "container-title": ["Upland Studies", "Upl. Stud."] }, "10.1/x")!;
    expect(article.container).toBe("Upland Studies");
    expect(article.collectionTitle).toBeUndefined();
  });

  it("Crossref: a work of the kind \"other\" with an ISBN and a container is a chapter", () => {
    const other = { type: "other", title: ["Upland Roads"], ISBN: ["9780262033848"], "container-title": ["Studies in Upland Life", "The Handbook of Upland Studies"] };
    expect(mapCrossref(other, "10.1/x")).toMatchObject({ type: "chapter", container: "The Handbook of Upland Studies", collectionTitle: "Studies in Upland Life" });
    // Without an ISBN the kind stays, and both names are kept.
    expect(mapCrossref({ ...other, ISBN: [] }, "10.1/x")).toMatchObject({ type: "other", container: "The Handbook of Upland Studies", collectionTitle: "Studies in Upland Life" });
    expect(mapCrossref({ ...other, "container-title": [] }, "10.1/x")!.type).toBe("other");
  });
});

describe("dates (FR-1038)", () => {
  type OpenAlexIn = Parameters<typeof mapOpenAlex>[0];
  it("OpenAlex: only as much of the date as its record states; where it does not say, 1 January is a year only", () => {
    const issued = (publication_date: string, publication_date_precision?: string | null) => mapOpenAlex({ title: "Upland Roads", type: "book", publication_date, publication_year: 2020, publication_date_precision } as OpenAlexIn)!.issued;
    expect(issued("2020-01-01", "year")).toBe("2020");
    expect(issued("2020-03-01", "month")).toBe("2020-03");
    expect(issued("2020-01-01", "month")).toBe("2020-01");
    expect(issued("2020-01-01", "day")).toBe("2020-01-01");
    expect(issued("2020-03-04", "day")).toBe("2020-03-04");
    for (const p of [undefined, null, "decade"]) {
      expect(issued("2020-01-01", p)).toBe("2020");
      expect(issued("2020-03-01", p)).toBe("2020-03-01");
    }
  });

  it("Crossref: the printed date before the earliest; a thesis has its approval date where it has no other", () => {
    const parts = (...n: Array<number | null>) => ({ "date-parts": [n] });
    const issued = (w: object) => mapCrossref({ type: "journal-article", title: ["Upland Roads"], ...w }, "10.1/x")!.issued;
    expect(issued({ issued: parts(2020, 11, 28), "published-online": parts(2020, 11, 28), "published-print": parts(2021, 2) })).toBe("2021-02");
    expect(issued({ issued: parts(2020, 11, 28), "published-online": parts(2020, 11, 28) })).toBe("2020-11-28");
    expect(issued({ issued: parts(2020, 11, 28), "published-print": parts(null) })).toBe("2020-11-28");
    expect(issued({ issued: parts(2019, 11, 2), "published-print": parts(2020, 0) })).toBe("2020");
    expect(issued({ type: "dissertation", issued: parts(null), approved: parts(2009, 5) })).toBe("2009-05");
    expect(issued({ type: "dissertation", issued: parts(2010), approved: parts(2009, 5) })).toBe("2010");
    expect(issued({ issued: parts(null), approved: parts(2009, 5) })).toBeUndefined();
  });
});

describe("an organisation as author (FR-1038)", () => {
  it("OpenAlex: one name where it is marked so; no mark, or another: as before", () => {
    const by = (type?: string | null) => mapOpenAlex({ title: "Upland Counts", type: "report", authorships: [{ author: { display_name: "Upland Research Center", type } }] } as Parameters<typeof mapOpenAlex>[0])!.creators;
    expect(by("organization")).toEqual([{ literal: "Upland Research Center", role: "author" }]);
    for (const t of [undefined, null, "human"]) expect(by(t)).toEqual([{ given: "Upland Research", family: "Center", role: "author" }]);
  });
});

describe("OpenAlex's kinds of work (FR-1038)", () => {
  // The 25 kinds of its documentation, each with the kind stored.
  it.each([
    ["article", "article-journal"], ["book", "book"], ["book-chapter", "chapter"], ["book-review", "article-journal"], ["conference-abstract", "other"], ["conference-paper", "article-journal"], ["data-paper", "article-journal"],
    ["dataset", "dataset"], ["dissertation", "thesis"], ["editorial", "article-journal"], ["erratum", "other"], ["letter", "article-journal"], ["other", "other"], ["paratext", "other"], ["peer-review", "other"],
    ["preprint", "preprint"], ["reference-entry", "chapter"], ["report", "report"], ["retraction", "other"], ["review", "article-journal"], ["software", "other"], ["software-paper", "other"], ["standard", "other"],
    ["study-registration", "other"], ["supplementary-materials", "other"],
  ])("%s is stored as %s", (kind, stored) => {
    expect(mapOpenAlex({ title: "Upland Roads", type: kind })!.type).toBe(stored);
  });

  it("a book review from a journal reads as a journal article, and is known as a review; a review of research is not one", () => {
    const works = (JSON.parse(fixture("openalex-find-stark-works-handbuilt.json")) as { results: Array<Parameters<typeof mapOpenAlex>[0]> }).results;
    const review = mapOpenAlex(works.find((w) => w.type === "book-review")!)!;
    expect(review).toMatchObject({ type: "article-journal", container: "Contemporary Sociology A Journal of Reviews", bookReview: true });
    expect(mapOpenAlex({ title: "Upland Roads", type: "review" })!.bookReview).toBeUndefined();
  });
});

describe("a publisher and its place (FR-1038)", () => {
  const of = (publisher: string, place?: string) => {
    const r = mapCrossref({ title: ["Upland Roads"], publisher, "publisher-location": place }, "10.1/x")!;
    return [r.publisher, r.publisherPlace];
  };
  it("a recorded real answer: the place that is glued to the publisher is its place", () => {
    const item = (JSON.parse(fixture("crossref-find-vaisey-motivation.json")) as { message: { items: Array<Parameters<typeof mapCrossref>[0]> } }).message.items.find((w) => w.publisher?.includes("PressNew"))!;
    expect(mapCrossref(item, "10.1/x")).toMatchObject({ publisher: "Oxford University Press", publisherPlace: "New York" });
  });
  it("is parted only where it is certain", () => {
    expect(of("Oxford University PressOxford")).toEqual(["Oxford University Press", "Oxford"]);
    expect(of("Oxford University PressNew York", "New York")).toEqual(["Oxford University Press", "New York"]);
    expect(of("Harbour BooksLagos", "Lagos")).toEqual(["Harbour Books", "Lagos"]);
    expect(of("Harbour Books", "Lagos")).toEqual(["Harbour Books", "Lagos"]);
    for (const p of ["Oxford University Press", "Oxford University Press (OUP)", "Oxford University Press New York", "Harbour BooksLagos", "ScienceOpen", "PeerJ"]) expect(of(p)).toEqual([p, undefined]);
    // The publisher's name may end with its town's.
    expect(of("University of Lagos", "Lagos")).toEqual(["University of Lagos", "Lagos"]);
  });
});

describe("byCreator: whether a work is by the creator a file names (FR-1040)", () => {
  const person = (given: string, family: string) => ({ given, family, role: "author" as const });
  const QUILL = person("Mirabel", "Quillfeather");
  it.each([
    ["Quillfeather", [QUILL], true],
    ["QUILLFEATHER, M.", [QUILL], true],
    ["Mirabel Quillfeather", [person("Ada", "Brackwater"), QUILL], true],
    ["Quillfeather et al.", [QUILL], true],
    ["Holm & Quillfeather", [QUILL], true],
    ["Mueller-Quillfeather", [QUILL], true],
    ["Müller", [person("Ida", "Muller")], true],
    ["O’Loomis", [person("Finn", "O'Loomis")], true],
    // A name kept whole (an organisation), or taken apart as if it were a person's.
    ["World Loom Society", [{ literal: "World Loom Society", role: "author" as const }], true],
    ["World Loom", [person("World Loom", "Society")], true],
    // Somebody else; what many names share ("van", an initial) says nothing.
    ["Quillfeather", [person("Ada", "Brackwater")], false],
    ["van Gemstone", [person("Jan", "van Tidewater")], false],
    ["M. Quillfeather", [person("M.", "Brackwater")], false],
    // Nobody on one of the two sides: it cannot be told.
    [undefined, [QUILL], undefined],
    ["M.", [QUILL], undefined],
    ["Quillfeather", [], undefined],
  ])("%s: %j → %s", (name, creators, is) => {
    expect(byCreator(name, { creators })).toBe(is);
  });
});

describe("lookupContextFor", () => {
  it("takes the project's policy, and marks encrypted projects sensitive", async () => {
    const deps: Deps = {
      clock: () => new Date(),
      deviceId: "d",
      hostname: "h",
      pid: process.pid,
      isPidAlive: () => true,
      appConfigDir: join(tmp, "config"),
      settleMs: 0,
      setInterval: () => ({}),
      clearInterval: () => {},
    };
    const lib = await createLibrary(join(tmp, "Lib2"), "Lib2", deps);
    const repo = await openTestRepo(lib, new KeyRing(), { scryptN: 2 ** 10, actor: "tester" });
    const gov = "identifiability:\n  containsIdentifiable: false\nencryption:\n  atRest: optional\nprocessing:\n  metadata_lookup: [openalex]\n";
    const plain = await repo.createProject({ name: "Plain", governanceYaml: gov, encryption: { enabled: false } });
    const enc = await repo.createProject({ name: "Enc", governanceYaml: gov, encryption: { enabled: true, passphrase: "pw" } });
    const http = client();
    const a = await lookupContextFor(repo, plain.project.id, http);
    const b = await lookupContextFor(repo, enc.project.id, http);
    expect(a).toMatchObject({ projectId: plain.project.id, actor: "tester", sensitive: false });
    expect(a.policy?.processing.metadata_lookup).toEqual(["openalex"]);
    expect(b.sensitive).toBe(true);
    // R379: title searches only where the project's rules say it holds no identifiable data.
    expect(a.titleSearchAllowed).toBe(true);
    const def = await repo.createProject({ name: "Default", governanceYaml: "", encryption: { enabled: true, passphrase: "pw" } });
    const ident = await repo.createProject({
      name: "Identifiable",
      governanceYaml: "identifiability:\n  containsIdentifiable: true\n  pseudonymizeFileNames: false\nencryption:\n  atRest: optional\n",
      encryption: { enabled: false },
    });
    expect((await lookupContextFor(repo, def.project.id, http)).titleSearchAllowed).toBe(false);
    expect((await lookupContextFor(repo, ident.project.id, http)).titleSearchAllowed).toBe(false);

    // R385 c: fail-closed. Rules that cannot be read (corrupted, or gone) give a null policy and no title search.
    const broken = await repo.createProject({ name: "Broken", governanceYaml: gov, encryption: { enabled: false } });
    const govFile = join(lib.root, broken.project.folder, "governance.yaml");
    await writeFile(govFile, "identifiability: [unclosed\n  ::: not rules");
    const c = await lookupContextFor(repo, broken.project.id, http);
    expect(c.policy).toBeNull();
    expect(c.titleSearchAllowed).toBe(false);
    await rm(govFile);
    const gone = await lookupContextFor(repo, broken.project.id, http);
    expect(gone.policy).toBeNull();
    expect(gone.titleSearchAllowed).toBe(false);
    // A locked encrypted project allows no title search, whatever its rules say (nothing can be stored in it).
    repo.lockProject(enc.project.id);
    const locked = await lookupContextFor(repo, enc.project.id, http);
    expect(locked.sensitive).toBe(true);
    expect(locked.titleSearchAllowed).toBe(false);
    repo.lockProject(def.project.id);
    expect((await lookupContextFor(repo, def.project.id, http)).titleSearchAllowed).toBe(false);
  });
});
