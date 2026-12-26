/**
 * FR-928: both captures clean the page in a separate process. They keep the sentences they had, and count the cleaned
 * HTML against the shared helper memory until its last use ends, including the page text job they do not wait for.
 */
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { setImmediate as turn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tinyPng } from "../../../../tests/fixtures/generate.mjs";
import { HelperBudget, helperUsage } from "../citation/sandbox-input.js";
import { makeKit, makeProject, OPEN_GOV, PASS, plainOf, type Kit } from "../export/test-kit.js";
import { type BoundedStripFrame, stripOutputBody } from "../helper-frames.mjs";
import * as helpers from "../helper-process.js";
import { whileOpen } from "../library.js";
import { LibraryClosedError, ProjectLockedError } from "../repo/errors.js";
import { HTML_CLEANER, ResourceMissingError, sourceResolver, useResolverForTests } from "../resources.js";
import { captureBrowserPage, htmlStripStats, htmlStripTuning } from "./browser-capture.js";
import { PRESCAN_LIMITS, SnapshotRefused, stripHtml } from "./html-strip.mjs";
import type { LinkCapture } from "./link-capture.js";
import { capturePastedPage, NoPagePartsError } from "./page-capture.js";
import { PageFetchEnded } from "./page-fetch/fetch.js";
import { holdPageTextWorkers } from "./page-text-testing.js";
import { PAGE_TEXT_MAX_CHARS, PAGE_TEXT_MAX_HTML_CHARS, PAGE_TEXT_MAX_WAITING, PAGE_TEXT_MAX_WORKERS, pageTextIdle, pageTextStats } from "./page-text.js";

const GOV = OPEN_GOV.replace("downloader]", "downloader, browser_capture, page_fetch]").replace(
  "requireLegalBasis: false", "defaultLegalBasis: { web-page: synthetic, social-media: synthetic }",
);
const url = "https://example.org/page";
const HTML = "<html><head><title>Kept</title></head><body><p>Tagkept page</p></body></html>";
const CHARGE = stripHtml(HTML).length; // Latin-1 on the wire, one byte a unit.
/** What a page text process's place counts, beside its page: that is the capture's own charge, never counted twice. */
const TEXT_PLACE = 1024 * 1024 + 4 * PAGE_TEXT_MAX_CHARS;
const callers = ["browser", "pasted"] as const;
type Caller = (typeof callers)[number];
const BUSY = "The service is busy, so the page's HTML was not kept; its screenshot was.";
const TIMED_OUT = "The page's HTML could not be processed in time, so only its screenshot was kept.";
const RECENT = "The page's HTML ran out of time recently, so only its screenshot was kept.";
const NOT_PROCESSED = "The page's HTML could not be processed, so only its screenshot was kept.";

let kit: Kit;
beforeEach(async () => {
  expect(helperUsage()).toBe(0);
  kit = await makeKit("ao-capture-charge-");
});
afterEach(async () => {
  vi.restoreAllMocks();
  useResolverForTests(undefined);
  await kit.lib.close();
  await pageTextIdle(kit.repo);
  await kit.close();
  await cleaned();
  await vi.waitFor(() => expect(pageTextStats().occupied).toBe(0)); // a place outlives its job until its process has ended
  expect(helperUsage()).toBe(0);
});

/** What this process holds once everything unused has been collected. */
async function memory() {
  setFlagsFromString("--expose-gc");
  await turn();
  (runInNewContext("gc") as () => void)();
  return process.memoryUsage();
}

/** Every cleaner has exited, so only the captures' own charges are left. */
const cleaned = () => vi.waitFor(() => expect(htmlStripStats()).toMatchObject({ active: 0, alive: 0, queued: 0 }));

function save(caller: Caller, projectId: string, html = HTML, picture = true, stop = new AbortController().signal) {
  if (caller === "browser") {
    return captureBrowserPage(kit.repo, projectId, { url, html, ...(picture ? { screenshotPng: tinyPng().toString("base64") } : {}) });
  }
  return capturePastedPage(kit.repo, projectId, url, {
    stop,
    fetch: async () => ({
      requestedUrl: url, finalUrl: url, browserVersion: "1", title: "", redirects: 0, status: 200, notes: [], html,
      ...(picture ? { png: tinyPng() } : {}),
    }),
  });
}

/** Stands in for the cleaner's process with one reply, and exits when it is killed. */
function answerWith(frame: BoundedStripFrame) {
  vi.spyOn(helpers, "startHelper").mockImplementationOnce(() => {
    let exit!: () => void;
    const exited = new Promise<void>((resolve) => { exit = resolve; });
    return {
      pid: 1, exited, dead: false, kill: exit, ref() {}, unref() {},
      request: async (_op, _body, _send, reserve) => {
        if (typeof frame.body === "string") reserve?.(frame.body.length, frame.body.length);
        return frame;
      },
    } as helpers.Helper<BoundedStripFrame>;
  });
}

/** Stands in for the cleaner's process with one that never answers, and exits when it is killed. */
function unanswering() {
  let exit!: () => void;
  const exited = new Promise<void>((resolve) => { exit = resolve; });
  const kill = vi.fn(exit);
  const launch = vi.spyOn(helpers, "startHelper").mockImplementationOnce(() => ({
    pid: 1, exited, dead: false, kill, ref() {}, unref() {},
    request: () => new Promise<BoundedStripFrame>(() => {}),
  }) as helpers.Helper<BoundedStripFrame>);
  return { launch, kill, exit };
}

describe("the sentence of a refused page", () => {
  const attributes = Array.from({ length: PRESCAN_LIMITS.attributes + 1 }, (_, i) => `a${i}`).join(" ");
  it.each([
    ["depth", "too deeply nested", "<div>".repeat(PRESCAN_LIMITS.depth + 1)],
    ["elements", "too many elements", "<b></b>".repeat(PRESCAN_LIMITS.elements + 1)],
    ["attributes", "too many attributes", `<p ${attributes}>`],
    ["attribute-bytes", "too many attribute bytes", `<p a="${"x".repeat(PRESCAN_LIMITS.attributeBytes)}">`],
  ])("names the cleaner's own reason, %s", async (_op, reason, html) => {
    const p = await makeProject(kit, GOV);
    expect(() => stripHtml(html)).toThrow(new SnapshotRefused(reason));
    expect(await save("browser", p.id, html)).toMatchObject({ status: "created", htmlNote: `The page's HTML was not kept (${reason}); its screenshot was.` });
    await expect(save("browser", p.id, html, false)).rejects.toMatchObject({
      name: "HtmlSnapshotRefusedError", message: `The page's HTML was not kept (${reason}); its screenshot was.`,
    });
    expect(await save("pasted", p.id, html)).toMatchObject({ parts: ["picture"], htmlNote: "refused" });
    await expect(save("pasted", p.id, html, false)).rejects.toBeInstanceOf(NoPagePartsError);
  });

  it.each([
    ["unsettled", "The page's HTML was not kept (its markup does not settle); its screenshot was."],
    ["failed", NOT_PROCESSED],
  ])("answers %s", async (op, message) => {
    const p = await makeProject(kit, GOV);
    answerWith({ id: 1, op });
    expect(await save("browser", p.id)).toMatchObject({ status: "created", htmlNote: message });
  });

  it("answers a launch that fails as a page that could not be processed", async () => {
    const p = await makeProject(kit, GOV);
    vi.spyOn(helpers, "startHelper").mockImplementationOnce(() => { throw new helpers.HelperError(); });
    expect(await save("browser", p.id)).toMatchObject({ htmlNote: NOT_PROCESSED });
  });

  it("tells a time-out, and the same page soon after, from a full service", async () => {
    const p = await makeProject(kit, GOV);
    const html = `<p>slow ${Math.random()}</p>`;
    const { timeoutMs } = htmlStripTuning;
    htmlStripTuning.timeoutMs = 1;
    try {
      expect(await save("browser", p.id, html)).toMatchObject({ htmlNote: TIMED_OUT });
    } finally {
      htmlStripTuning.timeoutMs = timeoutMs;
    }
    expect(await save("browser", p.id, html)).toMatchObject({ htmlNote: RECENT });
    await cleaned();
    // The shared helper memory is taken: refused before any process, and not remembered as a time-out.
    const other = new HelperBudget();
    onTestFinished(() => other.release());
    // In steps, as one large charge also needs that much free service heap.
    for (let i = 0; i < 24; i++) other.grow(16 * 1024 * 1024);
    const { started } = htmlStripStats();
    expect(await save("browser", p.id)).toMatchObject({ htmlNote: BUSY });
    expect(await save("pasted", p.id)).toMatchObject({ parts: ["picture"], htmlNote: "refused" });
    expect(htmlStripStats().started).toBe(started);
    other.release();
    expect(await save("browser", p.id)).not.toHaveProperty("htmlNote");
  });

  it.each(callers.flatMap((caller) => (["cleaner", "launcher"] as const).map((part) => [caller, part] as const)))("reports a missing cleaner as a missing installation, %s without its %s", async (caller, part) => {
    const p = await makeProject(kit, GOV);
    const missing = new ResourceMissingError(HTML_CLEANER);
    useResolverForTests({
      ...sourceResolver(),
      ...(part === "cleaner" ? { htmlStripWorkerUrl: () => { throw missing; } } : { jobLauncherPath: () => join(kit.tmp, "no-launcher.mjs") }),
    });
    await expect(save(caller, p.id)).rejects.toEqual(missing);
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
    expect(helperUsage()).toBe(0);
  });
});

// FR-985: the time a capture's page really has, through the captures' own pool. The pool's tests (strip-pool.test.ts)
// time pools of their own, and the budget test (html-strip.test.ts) compares the numbers.
it.each(callers)("gives the cleaning of a %s page its whole 20 s, and ends it then (FR-985)", async (caller) => {
  const p = await makeProject(kit, GOV);
  const cleaner = unanswering();
  let ended = false;
  // Only the pool's clock and timer are faked. No `vi.waitFor` meanwhile: it would move them.
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  try {
    // Without a screenshot the capture ends as soon as its cleaning has, so its end shows the cleaning's.
    const running = save(caller, p.id, `<p>slow ${Math.random()}</p>`, false);
    void running.then(() => { ended = true; }, () => { ended = true; });
    // A pasted page is checked and fetched first: turns of the event loop, and no time on the faked clock.
    for (const until = Date.now() + 10_000; !cleaner.launch.mock.calls.length && Date.now() < until;) await turn();
    expect(cleaner.launch).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(19_999);
    for (let i = 0; i < 20; i++) await turn();
    expect(cleaner.kill).not.toHaveBeenCalled();
    expect(ended).toBe(false);
    vi.advanceTimersByTime(1);
    expect(cleaner.kill).toHaveBeenCalledOnce();
    await expect(running).rejects.toMatchObject(
      caller === "browser" ? { name: "HtmlSnapshotRefusedError", message: TIMED_OUT } : { name: "NoPagePartsError" },
    );
  } finally {
    vi.useRealTimers();
    cleaner.exit(); // A test that failed before the kill would otherwise keep the place.
  }
});

describe.each(callers)("the charge for the cleaned HTML, %s", (caller) => {
  async function held() {
    const text = await holdPageTextWorkers();
    onTestFinished(() => text.dispose());
    return text;
  }

  it("is held through sealing and staging and the text job after the answer, then released", async () => {
    const text = await held();
    const p = await makeProject(kit, GOV);
    const create = kit.repo.createSource.bind(kit.repo);
    vi.spyOn(kit.repo, "createSource").mockImplementationOnce(async (...args) => {
      await cleaned();
      expect(helperUsage()).toBe(CHARGE);
      return create(...args);
    });
    const { sourceId } = await save(caller, p.id);
    await text.given("kept:article");
    expect(helperUsage()).toBe(CHARGE + TEXT_PLACE);
    const derive = kit.repo.addDerivedText.bind(kit.repo);
    vi.spyOn(kit.repo, "addDerivedText").mockImplementationOnce(async (...args) => {
      const made = await derive(...args);
      await vi.waitFor(() => expect(pageTextStats().occupied).toBe(0));
      expect(helperUsage()).toBe(CHARGE + 2 * args[2].text.length); // the page and its text, through the derived write
      return made;
    });
    await text.release();
    await pageTextIdle(kit.repo);
    await vi.waitFor(() => expect(helperUsage()).toBe(0));
    expect(kit.repo.addDerivedText).toHaveBeenCalledOnce();
    expect((await kit.repo.getSource(p.id, sourceId)).assets.filter((a) => a.kind === "page-text")).toHaveLength(1);
  });

  it.each(["lock", "close"])("is released when a %s ends the text job", async (how) => {
    const text = await held();
    const p = await makeProject(kit, GOV, true);
    await save(caller, p.id);
    await text.given("kept:article");
    await cleaned();
    expect(helperUsage()).toBe(CHARGE + TEXT_PLACE);
    if (how === "lock") await kit.repo.lockProject(p.id);
    else await kit.lib.close();
    await vi.waitFor(() => expect(helperUsage()).toBe(0));
  });

  it("is released when the store fails, and when a lock comes during cleaning", async () => {
    const p = await makeProject(kit, GOV, true);
    const failure = new Error("store");
    vi.spyOn(kit.repo, "createSource").mockRejectedValueOnce(failure);
    await expect(save(caller, p.id)).rejects.toBe(failure);
    await cleaned();
    expect(helperUsage()).toBe(0);
    const { started } = htmlStripStats();
    const running = save(caller, p.id);
    const refused = expect(running).rejects.toBeInstanceOf(ProjectLockedError);
    await vi.waitFor(() => expect(htmlStripStats().started).toBe(started + 1), { interval: 1 });
    await kit.repo.lockProject(p.id);
    await refused;
    await cleaned();
    expect(helperUsage()).toBe(0);
  });

  it.each(["kept", "timeout", "busy", "lock"])("covers the page as given, which is let go when its capture ends: %s", async (how) => {
    // The cleaner reads the caller's own string (FR-928). Only the capture and the pool hold it, so the heap shows it.
    const heap = async () => (await memory()).heapUsed;
    const units = 5 * 1024 * 1024;
    // On the V8 heap, as a real capture's string is. A large one decoded from a Buffer is not.
    const page = (tag: string) => JSON.parse(JSON.stringify(`<p${" ".repeat(units - 32)}>漢Tag${tag}</p>`)) as string;
    const p = await makeProject(kit, GOV, true);
    await save(caller, p.id, page("warm")); // Loads what a first capture loads.
    await pageTextIdle(kit.repo);
    await cleaned();
    const text = await held();
    const before = await heap();

    const tag = `${caller}${how}`; // A page that timed out is refused for a while, so each case has its own.
    const { timeoutMs } = htmlStripTuning;
    // The warm page's text place outlives its job until its process has ended; "busy" needs the whole allowance.
    await vi.waitFor(() => expect(helperUsage()).toBe(0), { timeout: 10_000 });
    const other = new HelperBudget();
    onTestFinished(() => other.release()); // also when the case fails: the cases after it start from nothing held
    if (how === "timeout") htmlStripTuning.timeoutMs = 1;
    if (how === "busy") for (let i = 0; i < 24; i++) other.grow(16 * 1024 * 1024);
    const { started } = htmlStripStats();
    const running = save(caller, p.id, page(tag)).then((r) => ("htmlNote" in r ? "refused" : "kept"), (e: Error) => e.name);
    if (how === "lock") {
      await vi.waitFor(() => expect(htmlStripStats().started).toBe(started + 1), { interval: 1 });
      expect(await heap() - before).toBeGreaterThan(units); // It takes two bytes a unit. V8 may free older memory meanwhile.
      expect(helperUsage()).toBeGreaterThan(2 * units);
      await kit.repo.lockProject(p.id);
    }
    expect(await running).toBe({ kept: "kept", timeout: "refused", busy: "refused", lock: "ProjectLockedError" }[how]);
    htmlStripTuning.timeoutMs = timeoutMs;
    other.release();
    await cleaned();
    // The page's text job still runs, on the cleaned page alone.
    if (how === "kept") await text.given(`${tag}:article`);
    expect(await heap() - before).toBeLessThan(units);
  });

  it("is released with the answer for a page above the text limit", async () => {
    const p = await makeProject(kit, GOV);
    const { started } = pageTextStats();
    const html = `<p>${"\u00a0".repeat(PAGE_TEXT_MAX_HTML_CHARS / 6)}</p>`;
    const { sourceId } = await save(caller, p.id, html);
    await cleaned();
    expect(helperUsage()).toBe(0);
    expect(pageTextStats().started).toBe(started);
    const snapshot = (await kit.repo.getSource(p.id, sourceId)).assets.find((a) => a.kind === "html-snapshot")!;
    expect(snapshot.bytes).toBe(stripHtml(html).length);
    expect(snapshot.bytes).toBeGreaterThan(PAGE_TEXT_MAX_HTML_CHARS);
  });
});

it("releases the charge when the library closes, or a pasted page is stopped, during cleaning", async () => {
  const p = await makeProject(kit, GOV);
  const stop = new AbortController();
  const { started } = htmlStripStats();
  const stopped = expect(save("pasted", p.id, HTML, true, stop.signal)).rejects.toMatchObject({ constructor: PageFetchEnded });
  await vi.waitFor(() => expect(htmlStripStats().started).toBe(started + 1), { interval: 1 });
  stop.abort();
  await stopped;
  const closed = expect(save("browser", p.id)).rejects.toBeInstanceOf(LibraryClosedError);
  await kit.lib.close();
  await closed;
  await cleaned();
  expect(helperUsage()).toBe(0);
});

it.each([
  ["pasted", "stop", PageFetchEnded], ["pasted", "lock", ProjectLockedError],
  ["browser", "close", LibraryClosedError], ["browser", "lock", ProjectLockedError],
] as const)("ends a %s page that waits for memory at once on %s, though nothing is given back", async (caller, how, error) => {
  const p = await makeProject(kit, GOV, true);
  const other = new HelperBudget();
  onTestFinished(() => other.release());
  other.charge(340 * 1024 * 1024);
  const { started } = htmlStripStats();
  const stop = new AbortController();
  const running = expect(whileOpen(kit.lib, how === "close" ? stop.signal : undefined, async (): Promise<unknown> => save(caller, p.id, HTML, true, stop.signal)))
    .rejects.toBeInstanceOf(error);
  await vi.waitFor(() => expect(htmlStripStats()).toMatchObject({ active: 0, queued: 1 }));
  if (how === "lock") await kit.repo.lockProject(p.id);
  else stop.abort();
  await running;
  expect(htmlStripStats()).toMatchObject({ queued: 0, started });
  expect(helperUsage()).toBe(other.charged);
  other.release();
  if (how === "lock") await kit.repo.unlockProject(p.id, PASS);
  expect(kit.repo.listSourceIds(p.id)).toEqual([]);
});

it.each([
  ["pasted", "stop", PageFetchEnded], ["pasted", "lock", ProjectLockedError],
  ["browser", "close", LibraryClosedError], ["browser", "lock", ProjectLockedError],
] as const)("ends a %s page that is being cleaned at once on %s, as one that still waits (FR-987)", async (caller, how, error) => {
  const p = await makeProject(kit, GOV, true);
  const cleaner = unanswering();
  const stop = new AbortController();
  // A page of its own: one that ran out of time would be refused for ten minutes.
  const html = `<p>running ${caller} ${how}</p>`;
  try {
    const outcome = whileOpen(kit.lib, how === "close" ? stop.signal : undefined, async (): Promise<unknown> => save(caller, p.id, html, true, stop.signal))
      .then(() => "saved", (e: unknown) => e);
    await vi.waitFor(() => expect(cleaner.launch).toHaveBeenCalledOnce());
    expect(htmlStripStats()).toMatchObject({ active: 1, queued: 0 });
    expect(cleaner.kill).not.toHaveBeenCalled();
    const locked = how === "lock" ? kit.repo.lockProject(p.id) : undefined;
    if (!locked) stop.abort();
    expect(cleaner.kill).toHaveBeenCalledOnce(); // Inside the lock or the stop itself, before anything is waited for.
    await locked;
    expect(await outcome).toBeInstanceOf(error);
    await cleaned();
    expect(helperUsage()).toBe(0);
    if (how === "lock") await kit.repo.unlockProject(p.id, PASS);
    expect(kit.repo.listSourceIds(p.id)).toEqual([]);
  } finally {
    cleaner.exit(); // A test that failed before the kill would otherwise keep the place.
  }
});

it("holds the charge through the text job of a page added to an earlier source", async () => {
  const text = await holdPageTextWorkers();
  onTestFinished(() => text.dispose());
  const p = await makeProject(kit, GOV);
  const { sourceId } = await captureBrowserPage(kit.repo, p.id, { url, screenshotPng: tinyPng().toString("base64") });
  const linkCapture = { captureUrl: async () => ({ status: "created", sourceId }) } as unknown as LinkCapture;
  expect(await captureBrowserPage(kit.repo, p.id, { url, html: HTML }, { linkCapture })).toMatchObject({ status: "merged" });
  await text.given("kept:article");
  await cleaned();
  expect(helperUsage()).toBe(CHARGE + TEXT_PLACE);
  await text.release();
  await pageTextIdle(kit.repo);
  await vi.waitFor(() => expect(helperUsage()).toBe(0));
});

it("holds a charge for each page whose text is made or waits, and none for a page the full text queue turned away", async () => {
  const text = await holdPageTextWorkers();
  onTestFinished(() => text.dispose());
  const p = await makeProject(kit, GOV);
  const room = PAGE_TEXT_MAX_WORKERS + PAGE_TEXT_MAX_WAITING;
  const sources: string[] = [];
  let charge = 0;
  for (let i = 0; i < room + 2; i++) {
    const html = `<p>Tagpage${i} ${"x".repeat(i)}</p>`;
    if (i < room) charge += stripHtml(html).length;
    sources.push((await save("browser", p.id, html)).sourceId);
    await cleaned();
    await vi.waitFor(() => expect(helperUsage()).toBe(charge + TEXT_PLACE * Math.min(i + 1, PAGE_TEXT_MAX_WORKERS)));
  }
  await text.release();
  await pageTextIdle(kit.repo);
  await vi.waitFor(() => expect(helperUsage()).toBe(0));
  const texts = await Promise.all(sources.map(async (id) => (await kit.repo.getSource(p.id, id)).assets.filter((a) => a.kind === "page-text").length));
  expect(texts).toEqual([...Array(room).fill(1), 0, 0]);
}, 60_000);

describe("a page also downloaded", () => {
  const LARGE = `<html><head><title>Declared large</title></head><body><p>${"\u00a0".repeat(PAGE_TEXT_MAX_HTML_CHARS / 6)}</p></body></html>`;
  const tiktok = "https://www.tiktok.com/@synthetic/video/7000000000000000001";
  /** A download that ends when the test says so. */
  function downloading(outcome: object) {
    let begin!: () => void;
    let end!: () => void;
    const begun = new Promise<void>((resolve) => { begin = resolve; });
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const captureUrl = async () => {
      begin();
      await ended;
      return outcome;
    };
    return { linkCapture: { captureUrl } as unknown as LinkCapture, begun, end };
  }

  it.each([
    ["an ordinary page, whose text may still be made", url, HTML, CHARGE, {}],
    ["a page above the text limit", url, LARGE, 0, {}],
    ["a post that never has page text", tiktok, HTML, 0, {}],
    ["a page the extension took for a post", url, HTML, 0, { postId: "synthetic" }],
  ])("keeps its charge during the download only while its HTML has a use: %s", async (_name, address, html, charge, extracted) => {
    const p = await makeProject(kit, GOV);
    const { sourceId } = await captureBrowserPage(kit.repo, p.id, { url, screenshotPng: tinyPng().toString("base64") });
    for (const status of ["created", "failed"]) {
      const before = (await memory()).arrayBuffers;
      const d = downloading(status === "created" ? { status, sourceId } : { status, url: address });
      const running = captureBrowserPage(kit.repo, p.id, { url: address, html, extracted }, { linkCapture: d.linkCapture });
      await d.begun;
      await cleaned();
      expect(helperUsage()).toBe(charge);
      // The large page's bytes have really gone. Node may free them a moment after the collection.
      await vi.waitFor(async () => expect((await memory()).arrayBuffers - before).toBeLessThan(1024 * 1024));
      d.end();
      const r = await running;
      expect(r).toMatchObject({ status: status === "created" ? "merged" : "created" });
      const saved = await kit.repo.getSource(p.id, r.sourceId);
      expect(saved.assets.find((a) => a.kind === "html-snapshot")!.bytes).toBe(Buffer.byteLength(stripHtml(html)));
      if (status === "failed" && address === url) expect(JSON.stringify(saved.source.title)).toContain(html === LARGE ? "Declared large" : "Kept");
      await pageTextIdle(kit.repo);
      await vi.waitFor(() => expect(helperUsage()).toBe(0));
    }
  });

  it("keeps an Instagram post's HTML during the download, as a failed one still leaves its caption to be stored", async () => {
    const p = await makeProject(kit, GOV);
    const address = "https://www.instagram.com/p/C0FAKEPOST1/";
    const html = await readFile(new URL("../../../../tests/fixtures/pages/instagram-post.html", import.meta.url), "utf8");
    const d = downloading({ status: "failed", url: address });
    const running = captureBrowserPage(kit.repo, p.id, { url: address, html }, { linkCapture: d.linkCapture });
    await d.begun;
    await cleaned();
    expect(helperUsage()).toBe(stripOutputBody(stripHtml(html)).length);
    d.end();
    const r = await running;
    expect(r).toMatchObject({ status: "created", download: { status: "failed" } });
    await pageTextIdle(kit.repo);
    const texts = (await kit.repo.getSource(p.id, r.sourceId)).assets.filter((a) => a.kind === "page-text");
    expect(texts).toHaveLength(1);
    expect((await plainOf(kit, p, texts[0]!.path)).toString()).toContain("estuary");
  });

  it("says why its HTML was not kept when its screenshot joins the downloaded source", async () => {
    const p = await makeProject(kit, GOV);
    const { sourceId } = await captureBrowserPage(kit.repo, p.id, { url, screenshotPng: tinyPng().toString("base64") });
    const linkCapture = { captureUrl: async () => ({ status: "created", sourceId }) } as unknown as LinkCapture;
    const html = "<div>".repeat(PRESCAN_LIMITS.depth + 1);
    expect(await captureBrowserPage(kit.repo, p.id, { url, html, screenshotPng: tinyPng().toString("base64") }, { linkCapture })).toMatchObject({
      status: "merged", htmlNote: "The page's HTML was not kept (too deeply nested); its screenshot was.",
    });
  });

  it("makes a page that needs its memory wait for the download's end, and no longer", async () => {
    const p = await makeProject(kit, GOV);
    const { sourceId } = await captureBrowserPage(kit.repo, p.id, { url, screenshotPng: tinyPng().toString("base64") });
    const d = downloading({ status: "created", sourceId });
    const first = captureBrowserPage(kit.repo, p.id, { url, html: HTML }, { linkCapture: d.linkCapture });
    await d.begun;
    await cleaned();
    // Everything else but one byte less than a place needs, as many held pages would leave it.
    const other = new HelperBudget();
    onTestFinished(() => other.release());
    const place = 50 * 1024 * 1024;
    const input = 4096 + 2 * HTML.length;
    for (let rest = 384 * 1024 * 1024 - helperUsage() - place - input + 1; rest > 0; rest -= 16 * 1024 * 1024) other.grow(Math.min(rest, 16 * 1024 * 1024));
    let ended = false;
    const second = save("pasted", p.id).finally(() => { ended = true; });
    await vi.waitFor(() => expect(htmlStripStats()).toMatchObject({ active: 0, queued: 1 }));
    await turn();
    expect(ended).toBe(false);
    d.end();
    await first;
    expect(await second).toMatchObject({ parts: ["picture", "html"] });
    other.release();
  });
});
