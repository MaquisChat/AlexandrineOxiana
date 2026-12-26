import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import rawSelectors from "./selectors.json";
import { validateSelectors } from "./selectors-schema.js";
import { SCREENSHOT_STEP_LONGEST_MS, createContentApi, snapshotHtml } from "./index.js";
import { ProfileCollector } from "./profile-scroll.js";

const selectors = validateSelectors(rawSelectors);
const fixtureHtml = (name: string) => readFileSync(join(process.env.AO_FIXTURE_PAGES!, name), "utf8");

describe("snapshotHtml (pre-strip in the page; the service strips again)", () => {
  it("drops scripts, event handlers and javascript: links, leaving the page itself untouched", () => {
    const doc = new DOMParser().parseFromString(fixtureHtml("instagram-post.html"), "text/html");
    doc.body.insertAdjacentHTML("beforeend", `<a id="j" href=" javascript:alert(1)">x</a><img id="i" src="/a.png" onerror="alert(1)"><noscript><img src="/track"></noscript>`);
    const html = snapshotHtml(doc);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<noscript/i);
    expect(html).not.toContain("should-be-stripped");
    expect(html).not.toContain("also-stripped");
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).toContain("Morning light over the estuary.");
    expect(html).toContain('id="i"');
    // The live document is not modified.
    expect(doc.querySelectorAll("script")).toHaveLength(2);
    expect(doc.body.getAttribute("onload")).toBe("void 0");
  });

  it("builds the copy in an inert document, never by cloning inside the live page (which would fetch media again)", () => {
    const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><body><video src="/v.mp4" preload="auto"></video><img src="/a.png"></body></html>`, "text/html");
    const clone = vi.spyOn(doc.documentElement, "cloneNode");
    const importNode = vi.spyOn(doc, "importNode");
    const create = vi.spyOn(doc.implementation, "createHTMLDocument");
    const html = snapshotHtml(doc);
    expect(clone).not.toHaveBeenCalled();
    expect(importNode).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    const inert = create.mock.results[0]!.value as Document;
    expect(inert).not.toBe(doc);
    expect(html).toContain('<video src="/v.mp4" preload="auto"></video>');
  });
});

it("collects exactly 5 Mi UTF-16 units and omits HTML one unit over", () => {
  const url = "https://example.org/field-notes";
  const doc = new DOMParser().parseFromString("<title>Field notes</title><p>One observation.</p>", "text/html");
  const page = { document: doc, location: { href: url } } as Window;
  const api = createContentApi(page, { finish: async () => undefined, cancel: () => {} });
  const limit = 5 * 1024 * 1024;
  // The astral character is one code point, two UTF-16 units and four UTF-8 bytes.
  const padding = doc.createComment("🙂");
  doc.body.append(padding);
  padding.appendData("x".repeat(limit - snapshotHtml(doc).length));

  const atLimit = api.collect(rawSelectors);
  expect(atLimit.html?.length).toBe(limit);
  expect(atLimit.htmlNote).toBeUndefined();
  expect(atLimit.extracted).toMatchObject({ canonicalUrl: url, caption: "Field notes" });

  padding.appendData("x");
  const overLimit = api.collect(rawSelectors);
  expect(overLimit.html?.length).toBeUndefined();
  expect(overLimit.extracted).toEqual(atLimit.extracted);
  expect(overLimit.htmlNote).toBe("The page's HTML is larger than 5 MB, so only the screenshot was kept.");
});

describe("ProfileCollector (profile as I scroll)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("only observes: counts post links as the user scrolls, never clicks, follows or scrolls", () => {
    document.open();
    document.write(fixtureHtml("instagram-profile.html"));
    document.close();
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    const click = vi.spyOn(HTMLElement.prototype, "click");
    const intoView = vi.fn();
    (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = intoView;
    const counts: number[] = [];
    const c = new ProfileCollector(document, window, "https://www.instagram.com/fieldnotes.example/", selectors, (n) => counts.push(n), { throttleMs: 0 });
    c.start();
    expect(c.count).toBe(6);

    // The user scrolls and the page loads more posts.
    const row = document.createElement("div");
    row.innerHTML = `<a href="/p/C0FAKEPOST7/"></a><a href="/p/C0FAKEPOST1/"></a>`;
    document.querySelector("main")!.append(row);
    window.dispatchEvent(new Event("scroll"));
    expect(c.count).toBe(7);
    expect(counts.at(-1)).toBe(7);

    const urls = c.stop();
    expect(urls).toHaveLength(7);
    expect(urls.at(-1)).toBe("https://www.instagram.com/p/C0FAKEPOST7/");
    // Stopped: further scrolling adds nothing.
    row.insertAdjacentHTML("beforeend", `<a href="/p/C0FAKEPOST8/"></a>`);
    window.dispatchEvent(new Event("scroll"));
    expect(c.count).toBe(7);

    expect(scrollTo).not.toHaveBeenCalled();
    expect(scrollBy).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(intoView).not.toHaveBeenCalled();
    expect(window.location.href).not.toContain("/p/");
  });

  it("stops and warns when the page navigates away from the profile it started on (single-page apps)", () => {
    document.open();
    document.write(fixtureHtml("instagram-profile.html"));
    document.close();
    history.pushState(null, "", "/fieldnotes.example/");
    const left: number[] = [];
    const c = new ProfileCollector(document, window, "https://www.instagram.com/fieldnotes.example/", selectors, () => {}, { throttleMs: 0, onLeave: (n) => left.push(n) });
    c.start();
    expect(c.count).toBe(6);
    // Staying on the profile's own tabs is fine.
    history.pushState(null, "", "/fieldnotes.example/reels/");
    document.querySelector("main")!.insertAdjacentHTML("beforeend", `<a href="/reel/C0FAKEREEL9/"></a>`);
    window.dispatchEvent(new Event("scroll"));
    expect(c.count).toBe(7);
    // The page moves to another account: listening ends, the links noted so far are kept.
    history.pushState(null, "", "/someone.else/");
    document.querySelector("main")!.insertAdjacentHTML("beforeend", `<a href="/p/OTHERPOST1/"></a>`);
    window.dispatchEvent(new Event("scroll"));
    expect(c.count).toBe(7);
    expect(c.left).toBe(true);
    expect(left).toEqual([7]);
    window.dispatchEvent(new Event("scroll"));
    expect(left).toEqual([7]);
    expect(c.stop()).toHaveLength(7);
    history.pushState(null, "", "/");
  });

  it("stops at 500 links (the service's per-request limit)", () => {
    document.open();
    document.write(`<main>${Array.from({ length: 600 }, (_, i) => `<a href="/p/P${String(i).padStart(5, "0")}/"></a>`).join("")}</main>`);
    document.close();
    const c = new ProfileCollector(document, window, "https://www.instagram.com/someone/", selectors, () => {}, { throttleMs: 0 });
    c.start();
    expect(c.count).toBe(500);
    expect(c.full).toBe(true);
    c.stop();
  });
});

it("the address a page was loaded with decides whether an unnamed data block is the shown video's (FR-1082)", () => {
  const doc = new DOMParser().parseFromString(`<div itemscope itemtype="http://schema.org/VideoObject"><meta itemprop="datePublished" content="2026-02-01T09:00:00-08:00"></div>`, "text/html");
  const collect = (loaded: string) => {
    const page = { document: doc, location: { href: "https://www.youtube.com/watch?v=FAKEvid0002" }, performance: { getEntriesByType: () => [{ name: loaded }] } } as unknown as Window;
    return createContentApi(page, { finish: async () => undefined, cancel: () => {} }).collect(rawSelectors).extracted.postedAt;
  };
  expect(collect("https://www.youtube.com/watch?v=FAKEvid0002&t=5s")).toBe("2026-02-01T09:00:00-08:00");
  expect(collect("https://www.youtube.com/watch?v=FAKEvid0001")).toBeUndefined();
});

it("says that the page moved inside itself only when its address without the part after # is another one (FR-1082)", () => {
  const doc = new DOMParser().parseFromString("<title>Field notes</title><p>x</p>", "text/html");
  const collect = (performance: unknown) =>
    createContentApi({ document: doc, location: { href: "https://example.org/b#two" }, performance } as unknown as Window, { finish: async () => undefined, cancel: () => {} }).collect(rawSelectors);
  const loadedWith = (name: string) => ({ getEntriesByType: (type: string) => (type === "navigation" ? [{ name }] : []) });
  expect(collect(loadedWith("https://example.org/a")).movedInside).toBe(true);
  for (const p of [loadedWith("https://example.org/b"), loadedWith("https://example.org/b#one"), loadedWith("no address"), { getEntriesByType: () => [] }, undefined]) expect(collect(p)).not.toHaveProperty("movedInside");
});

it("a page whose screenshot was given up in the middle is put back by itself", () => {
  vi.useFakeTimers();
  try {
    document.open();
    document.write(`<style>*{overflow-x:visible;overflow-y:visible}</style><h2 id="day" style="top: 1px; color: red; position: sticky;">Day 1</h2><p>text</p>`);
    document.close();
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const before = document.documentElement.outerHTML;
    const api = createContentApi(window, { finish: async () => undefined, cancel: () => {} });
    api.screenshotStart();
    expect(document.getElementById("day")!.style.position).toBe("relative");
    vi.advanceTimersByTime(SCREENSHOT_STEP_LONGEST_MS - 1);
    expect(document.documentElement.outerHTML).not.toBe(before);
    vi.advanceTimersByTime(1);
    expect(document.documentElement.outerHTML).toBe(before);
    expect(() => api.screenshotScroll(0)).toThrow("No screenshot in progress.");
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("a change that the page makes to its own style during the screenshot stays", () => {
  document.open();
  document.write(`<style>*{overflow-x:visible;overflow-y:visible}</style><h2 id="day" style="top: 1px; position: sticky;">Day 1</h2>`);
  document.close();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const api = createContentApi(window, { finish: async () => undefined, cancel: () => {} });
  api.screenshotStart();
  const { style } = document.getElementById("day")!;
  style.color = "blue";
  api.screenshotRestore();
  expect([style.color, style.position, style.getPropertyPriority("position"), style.top]).toEqual(["blue", "sticky", "", "1px"]);
  vi.restoreAllMocks();
});

/** A page with one sticky heading of this style, during a screenshot. */
const headingInScreenshot = (style: string) => {
  document.open();
  document.write(`<style>*{overflow-x:visible;overflow-y:visible}</style><h2 id="day" style="${style}">Day 1</h2>`);
  document.close();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const before = document.documentElement.outerHTML;
  const api = createContentApi(window, { finish: async () => undefined, cancel: () => {} });
  api.screenshotStart();
  return { api, before, heading: document.getElementById("day")! };
};

it("what the page itself replaces or removes during the screenshot does not come back; the rest does, with its priority", () => {
  const { api, heading } = headingInScreenshot("position: sticky; top: 1px; left: 2px; bottom: 3px !important;");
  heading.style.top = "";
  heading.style.left = "7px";
  api.screenshotRestore();
  const { style } = heading;
  expect([style.position, style.top, style.left, style.bottom, style.getPropertyPriority("bottom")]).toEqual(["sticky", "", "7px", "3px", "important"]);
  vi.restoreAllMocks();
});

it("a value that the page writes over the screenshot's own stays, also when the screenshot changes it once more", () => {
  const { api, heading } = headingInScreenshot("position: fixed; visibility: visible");
  api.screenshotHideFixed();
  heading.style.visibility = "collapse";
  api.screenshotHideFixed();
  expect(heading.style.visibility).toBe("hidden");
  api.screenshotRestore();
  expect(heading.style.visibility).toBe("collapse");
  vi.restoreAllMocks();
});

it("a style attribute is put back letter by letter, as the page wrote it", () => {
  const { api, before, heading } = headingInScreenshot("position:sticky;top:0;");
  expect(heading.style.position).toBe("relative");
  api.screenshotRestore();
  expect(document.documentElement.outerHTML).toBe(before);
  vi.restoreAllMocks();
});

it("a step that waits while the tab is hidden does not change the page once it was put back", async () => {
  vi.useFakeTimers();
  try {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((f) => frames.push(f)); // a hidden tab paints nothing
    const { api, before } = headingInScreenshot("top: 1px; position: sticky;");
    const step = api.screenshotScroll(0).then(
      () => "went on",
      (e: Error) => e.message,
    );
    await vi.advanceTimersByTimeAsync(SCREENSHOT_STEP_LONGEST_MS + 1000);
    expect(document.documentElement.outerHTML).toBe(before);
    for (let i = 0; i < 4; i++) {
      for (const f of frames.splice(0)) f(0);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(await step).toBe("No screenshot in progress.");
    expect(document.documentElement.outerHTML).toBe(before);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("waits ten seconds in all for pictures that never arrive, not at every place anew", async () => {
  vi.useFakeTimers();
  const { checkVisibility } = Element.prototype;
  Element.prototype.checkVisibility = () => true;
  try {
    const { api, heading } = headingInScreenshot("top: 1px");
    heading.insertAdjacentHTML("afterend", `<img src="/never.png">`);
    Object.defineProperty(document.querySelector("img")!, "complete", { value: false });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((f) => setTimeout(f, 16, 0) as unknown as number);
    let waited = 0;
    for (let i = 0; i < 12; i++) {
      let done = false;
      void api.screenshotScroll(i).then(() => (done = true));
      for (; !done; waited += 10) await vi.advanceTimersByTimeAsync(10);
    }
    expect(waited).toBeGreaterThan(10_000);
    expect(waited).toBeLessThan(13_000);
    api.screenshotRestore();
  } finally {
    Element.prototype.checkVisibility = checkVisibility;
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("a tab that shows a PDF, a picture, a film or a sound by itself is not read as a web page (FR-1087)", () => {
  const collect = (contentType: string) => {
    const doc = new DOMParser().parseFromString("<title>x</title><p>x</p>", "text/html");
    Object.defineProperty(doc, "contentType", { value: contentType });
    return () => createContentApi({ document: doc, location: { href: "https://example.org/x" } } as unknown as Window, { finish: async () => undefined, cancel: () => {} }).collect(rawSelectors);
  };
  for (const type of ["application/pdf", "image/png", "image/svg+xml", "video/mp4", "audio/mpeg"]) expect(collect(type), type).toThrow(/^Cannot access/);
  for (const type of ["text/html", "application/xhtml+xml", "text/plain", "application/json", "application/xml"]) expect(collect(type), type).not.toThrow();
});

describe("snapshotHtml: open components (FR-1079)", () => {
  const page = (light: string, shadow: string, mode: ShadowRootMode = "open") => {
    document.open();
    document.write(`<p>before </p><x-card>${light}</x-card><p> after</p>`);
    document.close();
    document.querySelector("x-card")!.attachShadow({ mode }).innerHTML = shadow;
    return document;
  };
  const words = (html: string) => new DOMParser().parseFromString(html, "text/html").body.textContent!.replace(/\s+/g, " ").trim();

  it("writes a component's text in its place, with what is put into its slots where the slots stand", () => {
    const html = snapshotHtml(page(`<b slot="name">quokka</b> numbat`, `<h2>head <slot name="name">nobody</slot> </h2><p>text <slot></slot> end </p><slot name="empty">fallback</slot>`));
    expect(words(html)).toBe("before head quokka text numbat end fallback after");
    expect(html).not.toMatch(/<slot/);
  });

  it("brings nothing back that is removed from a page, nor a component's style sheet", () => {
    const html = snapshotHtml(
      page("", `<style>p{color:red}</style><link rel="stylesheet" href="/c.css"><script>secretScript()</script><noscript><img src="/track"></noscript><p onclick="steal()">wombat</p><a href=" javascript:alert(1)">link</a><template><script>secretInTemplate()</script><img src="x" onerror="steal()"></template>`),
    );
    expect(html).toContain("wombat");
    expect(html).not.toMatch(/<script|<noscript|<style|<link|<template|onclick|onerror|javascript:|steal|track|secret/i);
  });

  it("goes into a component within a component, and leaves the page as it is", () => {
    const doc = page("", `<x-inner><i>slotted</i></x-inner>`);
    doc.querySelector("x-card")!.shadowRoot!.querySelector("x-inner")!.attachShadow({ mode: "open" }).innerHTML = "deep <slot></slot>";
    const before = doc.documentElement.outerHTML;
    expect(words(snapshotHtml(doc))).toBe("before deep slotted after");
    expect(doc.documentElement.outerHTML).toBe(before);
  });

  it("keeps, hidden, what a component has no slot for, and knows nothing of a closed component", () => {
    expect(snapshotHtml(page("<i>loading</i>", "<p>ready</p>"))).toMatch(/ready.*<div hidden=""><i>loading<\/i><\/div>/s);
    expect(snapshotHtml(page("", "<p>closed words</p>", "closed"))).not.toContain("closed words");
  });

  it("counts a component's text in the size that is measured", () => {
    const doc = page("", `<p>${"x".repeat(5 * 1024 * 1024)}</p>`);
    const collected = createContentApi({ document: doc, location: { href: "https://example.org/x" } } as unknown as Window, { finish: async () => undefined, cancel: () => {} }).collect(rawSelectors);
    expect(collected.html).toBeUndefined();
    expect(collected.htmlNote).toBe("The page's HTML is larger than 5 MB, so only the screenshot was kept.");
  });
});
