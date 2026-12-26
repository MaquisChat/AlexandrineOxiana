import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import rawSelectors from "../selectors.json";
import { validateSelectors } from "../selectors-schema.js";
import { collectPostLinks, extractPage } from "./index.js";

const selectors = validateSelectors(rawSelectors);
const fixture = (name: string): Document => {
  const html = readFileSync(join(process.env.AO_FIXTURE_PAGES!, name), "utf8");
  return new DOMParser().parseFromString(html, "text/html");
};
const page = (body: string, head = ""): Document => new DOMParser().parseFromString(`<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`, "text/html");

describe("extractPage", () => {
  it("reads an Instagram post", () => {
    const r = extractPage(fixture("instagram-post.html"), "https://www.instagram.com/p/C0FAKEPOST1/", selectors);
    expect(r).toEqual({
      platform: "instagram",
      kind: "post",
      canonicalUrl: "https://www.instagram.com/p/C0FAKEPOST1/",
      postId: "C0FAKEPOST1",
      handle: "fieldnotes.example",
      displayName: "Fieldnotes Example",
      caption: "Morning light over the estuary. Notes on tide levels to follow. #fieldwork #tides",
      postedAt: "2026-03-14T08:21:05.000Z",
      counts: { likes: 1204 },
      mediaUrls: ["https://www.instagram.com/media/ig-post-1.svg"],
    });
  });

  it("leaves the caption out when the markup changed (renamed classes), never picking other text", () => {
    const r = extractPage(fixture("instagram-post-renamed.html"), "https://www.instagram.com/p/C0FAKEPOST1/", selectors);
    expect(r.platform).toBe("instagram");
    expect(r.kind).toBe("post");
    expect(r.postId).toBe("C0FAKEPOST1");
    expect(r.caption).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain("Suggested for you");
    expect(r.counts?.likes).toBeUndefined();
  });

  it("reads a TikTok video; abbreviated counts (12.4K) are left out, blob: media dropped", () => {
    const r = extractPage(fixture("tiktok-video.html"), "https://www.tiktok.com/@riverwatch.example/video/7300000000000000001", selectors);
    expect(r).toEqual({
      platform: "tiktok",
      kind: "video",
      canonicalUrl: "https://www.tiktok.com/@riverwatch.example/video/7300000000000000001",
      postId: "7300000000000000001",
      handle: "riverwatch.example",
      displayName: "River Watch",
      caption: "River crossing at low tide. Counting the herons today #fieldwork",
      counts: { comments: 318, shares: 1050 },
      mediaUrls: ["https://www.tiktok.com/media/tt-cover-1.svg"],
    });
  });

  it("reads a YouTube watch page", () => {
    const r = extractPage(fixture("youtube-watch.html"), "https://www.youtube.com/watch?v=FAKEvid0001&t=42s", selectors);
    expect(r).toEqual({
      platform: "youtube",
      kind: "video",
      canonicalUrl: "https://www.youtube.com/watch?v=FAKEvid0001",
      postId: "FAKEvid0001",
      handle: "coastlab.example",
      displayName: "Coast Lab Example",
      caption: "Estuary sediment survey, part 2",
      postedAt: "2026-02-01T09:00:00-08:00",
      counts: { views: 48213, likes: 3456, comments: 27 },
      mediaUrls: ["https://www.youtube.com/media/yt-thumb-1.svg"],
    });
  });

  it("reads an Instagram profile page", () => {
    const r = extractPage(fixture("instagram-profile.html"), "https://www.instagram.com/fieldnotes.example/", selectors);
    expect(r).toEqual({
      platform: "instagram",
      kind: "profile",
      canonicalUrl: "https://www.instagram.com/fieldnotes.example/",
      handle: "fieldnotes.example",
      displayName: "Fieldnotes Example",
      mediaUrls: [],
    });
  });

  it("falls back to the generic reader on other sites", () => {
    const doc = page(
      "<article><h1>Ignored heading</h1><img src='/a.png'></article>",
      `<title>A page</title><link rel="canonical" href="https://news.example/story/1"><meta property="og:title" content="Tide tables published"><meta property="article:published_time" content="2026-01-05T10:00:00Z"><meta property="og:image" content="https://news.example/img/cover.jpg">`,
    );
    expect(extractPage(doc, "https://news.example/story/1?utm=x#top", selectors)).toEqual({
      platform: "web",
      kind: "page",
      canonicalUrl: "https://news.example/story/1",
      caption: "Tide tables published",
      postedAt: "2026-01-05T10:00:00Z",
      mediaUrls: ["https://news.example/img/cover.jpg"],
    });
  });

  it("omits a field whose selector matches more than one element (ambiguous, not guessed)", () => {
    const doc = page(`<main><article><a href="/p/C0FAKEPOST1/">March 14</a><ul class="_a9z6"><li><h1 class="_ap3a">first</h1></li><li><h1 class="_ap3a">second</h1></li></ul></article></main>`);
    expect(extractPage(doc, "https://www.instagram.com/p/C0FAKEPOST1/", selectors).caption).toBeUndefined();
  });

  it("does not accept a canonical link that points to another site, or a non-ISO date", () => {
    const doc = page(
      `<main><article><a href="/p/C0FAKEPOST1/"><time datetime="March 14">March 14</time></a></article></main>`,
      `<link rel="canonical" href="https://elsewhere.example/p/C0FAKEPOST1/">`,
    );
    const r = extractPage(doc, "https://www.instagram.com/p/C0FAKEPOST1/?igsh=abc#x", selectors);
    expect(r.canonicalUrl).toBe("https://www.instagram.com/p/C0FAKEPOST1/");
    expect(r.postedAt).toBeUndefined();
  });

  it("keeps line breaks of a caption written with <br>", () => {
    const doc = page(`<main><article><a href="/p/C0FAKEPOST1/">March 14</a><ul class="_a9z6"><li><h1 class="_ap3a">line one<br>line   two</h1></li></ul></article></main>`);
    expect(extractPage(doc, "https://www.instagram.com/p/C0FAKEPOST1/", selectors).caption).toBe("line one\nline two");
  });
});

describe("collectPostLinks", () => {
  it("collects the post and reel links visible on a profile, deduplicated, on the platform only", () => {
    const links = collectPostLinks(fixture("instagram-profile.html"), "https://www.instagram.com/fieldnotes.example/", selectors);
    expect(links).toEqual([
      "https://www.instagram.com/p/C0FAKEPOST1/",
      "https://www.instagram.com/p/C0FAKEPOST2/",
      "https://www.instagram.com/reel/C0FAKEREEL3/",
      "https://www.instagram.com/p/C0FAKEPOST4/",
      "https://www.instagram.com/p/C0FAKEPOST5/",
      "https://www.instagram.com/p/C0FAKEPOST6/",
    ]);
  });

  it("collects nothing on a site it does not know", () => {
    expect(collectPostLinks(page(`<a href="/p/X1/">x</a>`), "https://news.example/", selectors)).toEqual([]);
  });
});

describe("limits (R112)", () => {
  it("drops media links longer than 2,048 characters (50 og:image tags of 1 MB each → none)", () => {
    const huge = `https://news.example/${"a".repeat(1024 * 1024)}`;
    const doc = page("<p>x</p>");
    for (let i = 0; i < 50; i++) {
      // Built with the DOM API: parsing 50 MB of markup in jsdom takes longer than the test itself.
      const m = doc.createElement("meta");
      m.setAttribute("property", "og:image");
      m.setAttribute("content", `${huge}${i}`);
      doc.head.append(m);
    }
    const r = extractPage(doc, "https://news.example/story", selectors);
    expect(r.mediaUrls).toEqual([]);
  });

  it("keeps at most 50 media links", () => {
    const head = Array.from({ length: 80 }, (_, i) => `<meta property="og:image" content="https://news.example/img/${i}.jpg">`).join("");
    const r = extractPage(page("<p>x</p>", head), "https://news.example/story", selectors);
    expect(r.mediaUrls).toHaveLength(50);
    expect(r.mediaUrls[49]).toBe("https://news.example/img/49.jpg");
  });

  it("ignores a canonical link to another post on the same platform", () => {
    const doc = page(`<main></main>`, `<link rel="canonical" href="https://www.instagram.com/p/C0OTHERPOST/">`);
    const r = extractPage(doc, "https://www.instagram.com/p/C0FAKEPOST1/", selectors);
    expect(r.canonicalUrl).toBe("https://www.instagram.com/p/C0FAKEPOST1/");
    const yt = page(`<main></main>`, `<link rel="canonical" href="https://www.youtube.com/watch?v=OTHERvid001">`);
    expect(extractPage(yt, "https://www.youtube.com/watch?v=FAKEvid0001", selectors).canonicalUrl).toBe("https://www.youtube.com/watch?v=FAKEvid0001");
    const profile = page(`<main></main>`, `<link rel="canonical" href="https://www.instagram.com/someone.else/">`);
    expect(extractPage(profile, "https://www.instagram.com/fieldnotes.example/", selectors).canonicalUrl).toBe("https://www.instagram.com/fieldnotes.example/");
  });

  it("matches selector patterns against at most the first 20,000 characters", () => {
    const custom = validateSelectors({
      ...rawSelectors,
      platforms: { ...rawSelectors.platforms, generic: { pages: { page: { fields: { caption: [{ css: "p#v", pattern: "^[^x]*(x)$" }] } } } } },
    });
    const short = page(`<p id="v">${"a".repeat(100)}x</p>`);
    expect(extractPage(short, "https://news.example/", custom).caption).toBe("x");
    const long = page(`<p id="v">${"a".repeat(30_000)}x</p>`);
    expect(extractPage(long, "https://news.example/", custom).caption).toBeUndefined();
  });
});

describe("a page that moved inside its site keeps nothing of the post before (FR-1082)", () => {
  const FIRST = "https://www.youtube.com/watch?v=FAKEvid0001";
  const SECOND = "https://www.youtube.com/watch?v=FAKEvid0002";
  const block = (itemid = "") =>
    `<div id="watch7-content" itemscope ${itemid ? `itemid="${itemid}"` : ""} itemtype="http://schema.org/VideoObject"><meta itemprop="datePublished" content="2026-02-01T09:00:00-08:00"><meta itemprop="interactionCount" content="48213"><link itemprop="thumbnailUrl" href="https://i.ytimg.example/first.jpg"></div>`;
  const watch = (id: string, title: string) =>
    `<ytd-app><ytd-watch-flexy video-id="${id}"><ytd-watch-metadata><h1><yt-formatted-string>${title}</yt-formatted-string></h1></ytd-watch-metadata></ytd-watch-flexy></ytd-app>`;
  const read = { postedAt: "2026-02-01T09:00:00-08:00", counts: { views: 48213 }, mediaUrls: ["https://i.ytimg.example/first.jpg"] };

  it("YouTube: the data block of the first video gives a second one no date, no views and no thumbnail", () => {
    for (const itemid of [FIRST, "https://www.youtube.com/shorts/FAKEvid0001"]) {
      const r = extractPage(page(watch("FAKEvid0002", "The second film") + block(itemid)), SECOND, selectors, FIRST);
      expect(r).toEqual({ platform: "youtube", kind: "video", canonicalUrl: SECOND, postId: "FAKEvid0002", caption: "The second film", mediaUrls: [] });
    }
    // The block names another video: neither the canonical link nor the first address speaks for it.
    const canonical = `<link rel="canonical" href="${SECOND}">`;
    expect(extractPage(page(watch("FAKEvid0002", "The second film") + block(FIRST), canonical), SECOND, selectors, SECOND)).toEqual({ platform: "youtube", kind: "video", canonicalUrl: SECOND, postId: "FAKEvid0002", caption: "The second film", mediaUrls: [] });
    // A block that names no video, on a page loaded for the first one, or on a page of which nobody knows.
    for (const loaded of [FIRST, undefined]) {
      const r = extractPage(page(watch("FAKEvid0002", "The second film") + block()), SECOND, selectors, loaded);
      expect([r.postedAt, r.counts, r.mediaUrls]).toEqual([undefined, undefined, []]);
    }
  });

  it("YouTube: the block of the shown video is read, by its own address, the canonical link or the address of loading", () => {
    const body = (itemid?: string) => watch("FAKEvid0001", "The first film") + block(itemid);
    expect(extractPage(page(body(FIRST)), `${FIRST}&t=42s`, selectors)).toMatchObject(read);
    expect(extractPage(page(body("https://www.youtube.com/shorts/FAKEvid0001")), "https://www.youtube.com/shorts/FAKEvid0001", selectors)).toMatchObject(read);
    expect(extractPage(page(body(), `<link rel="canonical" href="${FIRST}">`), FIRST, selectors)).toMatchObject(read);
    expect(extractPage(page(body()), FIRST, selectors, `${FIRST}&pp=abc`)).toMatchObject(read);
  });

  it("Instagram: an article that shows another post gives nothing", () => {
    const article = (id: string) =>
      `<main><article><header><a role="link" href="/fieldnotes.example/">fieldnotes.example</a><span class="x1lliihq">Fieldnotes Example</span></header><div class="_aagv"><img src="/media/a.jpg"></div><section><a href="/p/${id}/liked_by/"><span class="html-span">1,204</span> likes</a></section><ul class="_a9z6"><li><h1 class="_ap3a">Words of ${id}</h1></li></ul><a href="/p/${id}/"><time datetime="2026-03-14T08:21:05.000Z">March 14</time></a></article></main>`;
    const url = "https://www.instagram.com/p/C0FAKEPOST2/";
    expect(extractPage(page(article("C0FAKEPOST1")), url, selectors)).toEqual({ platform: "instagram", kind: "post", canonicalUrl: url, postId: "C0FAKEPOST2", mediaUrls: [] });
    expect(extractPage(page(article("C0FAKEPOST2")), url, selectors)).toMatchObject({ handle: "fieldnotes.example", caption: "Words of C0FAKEPOST2", counts: { likes: 1204 } });
  });

  const URL2 = "https://www.tiktok.com/@riverwatch.example/video/7300000000000000002";
  const counts = (n: number) => `<strong data-e2e="like-count">${n}</strong><strong data-e2e="comment-count">${n + 1}</strong><strong data-e2e="share-count">${n + 2}</strong>`;
  const item = (id: string, n: number) =>
    `<article data-e2e="recommend-list-item-container"><div id="xgwrapper-0-${id}"><video poster="/media/${id}.jpg"></video></div>${counts(n)}</article>`;

  it("TikTok: in a list of videos only the shown one's numbers and picture count", () => {
    const both = extractPage(page(item("7300000000000000001", 10) + item("7300000000000000002", 20)), URL2, selectors);
    expect(both).toMatchObject({ counts: { likes: 20, comments: 21, shares: 22 }, mediaUrls: ["https://www.tiktok.com/media/7300000000000000002.jpg"] });
    const stale = extractPage(page(item("7300000000000000001", 10)), URL2, selectors, URL2);
    expect(stale).toEqual({ platform: "tiktok", kind: "video", canonicalUrl: URL2, postId: "7300000000000000002", handle: "riverwatch.example", mediaUrls: [] });
  });

  it("TikTok: a layer over a profile that still shows another video gives nothing; a photo post is read on the page loaded for it", () => {
    const layer = (id: string) =>
      `<div role="dialog"><div id="xgwrapper-2-${id}"><video poster="/media/${id}.jpg"></video></div><span data-e2e="browse-username">riverwatch.example</span><span data-e2e="browser-nickname"><span>River Watch</span></span><h1 data-e2e="browse-video-desc">Words of ${id}</h1></div>`;
    expect(extractPage(page(layer("7300000000000000001")), URL2, selectors)).toEqual({ platform: "tiktok", kind: "video", canonicalUrl: URL2, postId: "7300000000000000002", handle: "riverwatch.example", mediaUrls: [] });
    expect(extractPage(page(layer("7300000000000000002")), URL2, selectors)).toMatchObject({ displayName: "River Watch", caption: "Words of 7300000000000000002", mediaUrls: ["https://www.tiktok.com/media/7300000000000000002.jpg"] });
    const PHOTO = "https://www.tiktok.com/@riverwatch.example/photo/7300000000000000003";
    const photo = `<article data-e2e="recommend-list-item-container">${counts(30)}</article>`;
    expect(extractPage(page(photo), PHOTO, selectors, PHOTO).counts).toEqual({ likes: 30, comments: 31, shares: 32 });
    expect(extractPage(page(photo), PHOTO, selectors, URL2).counts).toBeUndefined();
  });
});

describe("TikTok: markup that stands in no layer (FR-1082)", () => {
  const VIDEO = "https://www.tiktok.com/@second.example/video/7300000000000000002";
  const block = (player: string) =>
    page(`<div>${player}<video poster="/media/a.jpg"></video><span data-e2e="browse-username">first.example</span><span data-e2e="browser-nickname"><span>First</span></span><div data-e2e="browse-video-desc">First words</div><strong data-e2e="like-count">10</strong><strong data-e2e="comment-count">11</strong><strong data-e2e="share-count">12</strong></div>`);
  const nothing = { platform: "tiktok", kind: "video", canonicalUrl: VIDEO, postId: "7300000000000000002", handle: "second.example", mediaUrls: [] };
  const all = { handle: "first.example", displayName: "First", caption: "First words", counts: { likes: 10, comments: 11, shares: 12 }, mediaUrls: ["https://www.tiktok.com/media/a.jpg"] };

  it("a player of another video, or none on a page loaded for another one, gives nothing but the address's account", () => {
    expect(extractPage(block(`<div id="xgwrapper-0-7300000000000000001"></div>`), VIDEO, selectors, VIDEO)).toEqual(nothing);
    expect(extractPage(block(""), VIDEO, selectors, "https://www.tiktok.com/@first.example/video/7300000000000000001")).toEqual(nothing);
    expect(extractPage(block(""), VIDEO, selectors)).toEqual(nothing);
  });

  it("a player that stands in the list of videos says nothing about a block outside it", () => {
    const list = `<article data-e2e="recommend-list-item-container"><div id="xgwrapper-1-7300000000000000002"></div><a href="/@second.example"><p>Second</p></a><div data-e2e="video-desc">Second words</div><strong data-e2e="like-count">20</strong></article>`;
    expect(extractPage(page(block("").body.innerHTML + list), VIDEO, selectors, "https://www.tiktok.com/@first.example/video/7300000000000000001")).toEqual({ ...nothing, displayName: "Second", caption: "Second words", counts: { likes: 20 } });
    // Without a number of its own the list's video gets none, not the other block's.
    const bare = list.replace(/<strong.*<\/strong>/, "");
    expect(extractPage(page(block("").body.innerHTML + bare), VIDEO, selectors, "https://www.tiktok.com/@first.example/video/7300000000000000001")).toEqual({ ...nothing, displayName: "Second", caption: "Second words" });
  });

  it("the player of this video, or a page loaded for it, or a layer that names no player, is read", () => {
    expect(extractPage(block(`<div id="xgwrapper-0-7300000000000000002"></div>`), VIDEO, selectors)).toMatchObject(all);
    expect(extractPage(block(""), VIDEO, selectors, VIDEO)).toMatchObject(all);
    expect(extractPage(page(`<div role="dialog">${block("").body.innerHTML}</div>`), VIDEO, selectors)).toMatchObject(all);
  });
});

describe("any other site: a page that moved inside itself, and a repeated og:title (FR-1082)", () => {
  const HEAD = `<title>The second story - Tide News</title><link rel="canonical" href="https://news.example/story/1"><meta property="og:title" content="The first story"><meta property="article:published_time" content="2026-01-05T10:00:00Z"><meta property="og:image" content="https://news.example/img/first.jpg">`;

  it("its address and its window's title count, nothing else of its head", () => {
    expect(extractPage(page("<p>x</p>", HEAD), "https://news.example/story/2?a=b#top", selectors, "https://news.example/story/1")).toEqual({
      platform: "web", kind: "page", canonicalUrl: "https://news.example/story/2?a=b", caption: "The second story - Tide News", mediaUrls: [],
    });
  });

  it("a jump inside the page, and a page of which nothing is known, are read as before", () => {
    for (const loaded of ["https://news.example/story/1#comments", undefined, "not an address"]) {
      expect(extractPage(page("<p>x</p>", HEAD), "https://news.example/story/1#top", selectors, loaded)).toMatchObject({ caption: "The first story", postedAt: "2026-01-05T10:00:00Z" });
    }
  });

  it("an address that the page only tidied is no move; another query or another page behind \"#/\" is one", () => {
    const at = (loaded: string, now: string) => extractPage(page("<p>x</p>", HEAD), now, selectors, loaded).postedAt !== undefined;
    const S = "https://news.example/story/1";
    for (const [loaded, now] of [[`${S}?utm_source=nl&utm_medium=mail`, S], [`${S}?a=1&fbclid=x`, `${S}?a=1`], [`${S}?gclid=x`, S], [`${S}?igsh=x`, S], [`${S}?igshid=x`, S], [`${S}?mc_cid=x`, S], [`${S}?mc_eid=y`, S], [S, `${S}/`], [S, `${S}#/`], [`${S}#top`, `${S}#two`], [`${S}#/story/1`, `${S}#/story/1`]] as const) {
      expect(at(loaded, now), `${loaded} -> ${now}`).toBe(true);
    }
    for (const [loaded, now] of [["https://news.example/a?id=1", "https://news.example/a?id=2"], [`${S}#/story/1`, `${S}#/story/2`], [`${S}#!one`, `${S}#!two`], [S, `${S}#/story/2`]] as const) {
      expect(at(loaded, now), `${loaded} -> ${now}`).toBe(false);
    }
  });

  it("of several og:title the last one counts", () => {
    const doc = page("<p>x</p>", `${HEAD}<meta property="og:title" content="The second story">`);
    expect(extractPage(doc, "https://news.example/story/1", selectors).caption).toBe("The second story");
  });
});

describe("the videos a YouTube channel shows (FR-1083)", () => {
  const OWN = ["FAKEvid0001", "FAKEsho0001", "FAKEvid0003", "FAKEvid0002"].map((id) => `https://www.youtube.com/watch?v=${id}`);
  const cards = (...inner: string[]) => page(`<ytd-rich-grid-renderer><div id="contents">${inner.map((i) => `<ytd-rich-item-renderer>${i}</ytd-rich-item-renderer>`).join("")}</div></ytd-rich-grid-renderer>`);

  it("notes videos and Shorts of present and older cards, none of a shelf, a suggestion, a player's list or a hidden page", () => {
    expect(collectPostLinks(fixture("youtube-channel.html"), "https://www.youtube.com/@coastlab.example/videos", selectors)).toEqual(OWN);
  });

  it("by the channel's number: a card that names channels, and not surely this one, is passed over", () => {
    const own = "/channel/UCFAKEchannel00000000001";
    const doc = cards(`<a href="/watch?v=FAKEvid0001">a</a>`, `<a href="/watch?v=FAKEvid0002">b</a><a href="${own}">Own</a>`, `<a href="/watch?v=FAKEoth0001">c</a><a href="/channel/UCFAKEchannel00000000002">Other</a>`, `<a href="/watch?v=FAKEoth0002">d</a><a href="/@another.channel">Other</a>`);
    expect(collectPostLinks(doc, `https://www.youtube.com${own}`, selectors)).toEqual(OWN.slice(0, 1).concat("https://www.youtube.com/watch?v=FAKEvid0002"));
  });

  it("opened by its name: a card that names the channel by the number in the canonical link is its own", () => {
    const doc = cards(`<a href="/watch?v=FAKEvid0001">a</a><a href="/channel/UCFAKEchannel00000000001">Own</a>`);
    doc.head.innerHTML = `<link rel="canonical" href="https://www.youtube.com/channel/UCFAKEchannel00000000001">`;
    expect(collectPostLinks(doc, "https://www.youtube.com/@coastlab.example/videos", selectors)).toEqual(OWN.slice(0, 1));
  });

  it("a card of a playlist, a podcast or a release gives no link: its first video may be another channel's", () => {
    const list = `<a href="/watch?v=FAKEoth0001&amp;list=PLfake">Films</a><a href="/watch?v=FAKEoth0001&amp;pp=abc">Films</a><a href="/playlist?list=PLfake">View full playlist</a>`;
    const doc = cards(list, `<ytd-rich-grid-media>${list}</ytd-rich-grid-media>`, `<a href="/watch?v=FAKEvid0001&amp;pp=abc">a</a>`);
    expect(collectPostLinks(doc, "https://www.youtube.com/@coastlab.example/podcasts", selectors)).toEqual(OWN.slice(0, 1));
  });

  it("keeps nothing but links to videos and Shorts", () => {
    const doc = cards(`<a href="/playlist?list=PLfake">list</a><a href="https://elsewhere.example/watch?v=FAKEvid0001">x</a><a href="#">y</a>`, `<a href="/shorts/FAKEsho0001">s</a>`);
    expect(collectPostLinks(doc, "https://www.youtube.com/@coastlab.example/shorts", selectors)).toEqual(["https://www.youtube.com/watch?v=FAKEsho0001"]);
  });
});

describe("YouTube channels under every address the app knows (FR-1083)", () => {
  const YT = "https://www.youtube.com/";
  const at = (path: string, doc = page("")) => extractPage(doc, YT + path, selectors);

  it("a name of any alphabet and of one or two letters, written out or with percent escapes", () => {
    for (const [name, path] of [["\u5b57", "@%E5%AD%97"], ["ab", "@ab/videos"], ["\u6d77\u5cb8\u7814\u7a76", "@\u6d77\u5cb8\u7814\u7a76/community"], ["coastlab.example", "@coastlab.example"]]) {
      expect(at(path!), path).toMatchObject({ kind: "channel", handle: name });
    }
    expect(at("@%E5%AD%97/videos").canonicalUrl).toBe(`${YT}@%E5%AD%97`);
    // Malformed escapes name nobody, and "@" alone is no name.
    for (const path of ["@%E5%AD", "@"]) expect(at(path)).toMatchObject({ kind: "page", mediaUrls: [] });
  });

  it("/c/, /user/ and /channel/ are channels without a handle; a canonical link to another one does not count", () => {
    for (const path of ["c/CoastLab", "user/coastlab", "channel/UCFAKEchannel00000000001"]) {
      const r = at(`${path}/videos`);
      expect(r, path).toEqual({ platform: "youtube", kind: "channel", canonicalUrl: YT + path, mediaUrls: [] });
    }
    expect(at("c/CoastLab", page("", `<link rel="canonical" href="${YT}c/AnotherLab">`)).canonicalUrl).toBe(`${YT}c/CoastLab`);
    expect(at("about/")).toMatchObject({ kind: "page" });
  });

  it("a video's channel is read from its link in the same way, and the name a present channel page shows", () => {
    const watch = (href: string) => page(`<ytd-watch-metadata><ytd-channel-name><a href="${href}">Coast Lab</a></ytd-channel-name></ytd-watch-metadata>`);
    expect(at("watch?v=FAKEvid0001", watch("/@%E5%AD%97")).handle).toBe("\u5b57");
    expect(at("watch?v=FAKEvid0001", watch("/@ab")).handle).toBe("ab");
    for (const href of ["/@%E5%AD", "/channel/UCFAKEchannel00000000001"]) {
      const r = at("watch?v=FAKEvid0001", watch(href));
      expect(r.displayName, href).toBe("Coast Lab");
      expect(r, href).not.toHaveProperty("handle");
    }
    expect(at("c/CoastLab", fixture("youtube-channel.html")).displayName).toBe("Coast Lab Example");
  });
});

describe("an Instagram post opened by its own address stands in no article (FR-1084)", () => {
  const URL_ = "https://www.instagram.com/p/C0FAKEPOST1/";
  const row = (...names: string[]) => `<div>${names.map((n) => `<a role="link" href="/${n}/">${n}</a>`).join(" and ")}<a href="/explore/locations/123/estuary/">Estuary</a></div><hr>`;
  const own = `<a href="/fieldnotes.example/p/C0FAKEPOST1/"><span><time datetime="2026-03-14T08:21:05.000Z">March 14</time></span></a>`;
  const comment = `<a href="/visitor.example/">visitor.example</a><a href="/p/C0FAKEPOST1/c/18000000000000001/"><time datetime="2026-03-15T10:00:00.000Z">1d</time></a>`;
  const more = `<div><span>More posts from</span> <a href="/another.example/">another.example</a></div><a href="/another.example/p/C0OTHERPOST/"><time datetime="2020-01-01T00:00:00.000Z">2020</time></a>`;
  const main = (inner: string) => page(`<section><main><div><div><div><div><div>${inner}</div></div></div></div></div></main></section>`);
  const at = (inner: string) => extractPage(main(inner), URL_, selectors);

  it("reads author, words, date and likes of the post, none of a comment or of the posts below", () => {
    const likes = `<a href="/p/C0FAKEPOST1/liked_by/"><span class="html-span">1,204</span> likes</a>`;
    expect(at(`${row("fieldnotes.example")}<h1 class="_ap3a">Morning light.</h1>${comment}${own}${likes}${more}`)).toEqual({
      platform: "instagram", kind: "post", canonicalUrl: URL_, postId: "C0FAKEPOST1", handle: "fieldnotes.example", caption: "Morning light.", postedAt: "2026-03-14T08:21:05.000Z", counts: { likes: 1204 }, mediaUrls: [],
    });
  });

  it("takes the author from the row above the line where the post's own link names nobody, if that row names one account", () => {
    const plain = own.replace("/fieldnotes.example/p/", "/p/");
    expect(at(row("fieldnotes.example") + plain + more)).toMatchObject({ handle: "fieldnotes.example", postedAt: "2026-03-14T08:21:05.000Z" });
    expect(at(row("fieldnotes.example", "partner.example") + plain + more)).not.toHaveProperty("handle");
  });

  it("a row above a line that holds a comment, or that follows another link of the post, names no author", () => {
    const plain = own.replace("/fieldnotes.example/p/", "/p/");
    const author = `<div><a href="/fieldnotes.example/">fieldnotes.example</a></div>`;
    expect(at(`${author}<div>${comment}</div><hr>${plain}`)).not.toHaveProperty("handle");
    expect(at(`<div>${comment}</div><hr>${plain}`)).not.toHaveProperty("handle");
    expect(at(`<div>${author}</div><section><div><a href="/friend.example/">friend.example</a></div><hr></section>${plain}`)).not.toHaveProperty("handle");
  });

  it("leaves everything out rather than take it from another post, a comment or a quoted post", () => {
    const nothing = { platform: "instagram", kind: "post", canonicalUrl: URL_, postId: "C0FAKEPOST1", mediaUrls: [] };
    expect(at(more)).toEqual(nothing);
    expect(at(`<div>${comment}</div>${more}`)).toEqual(nothing);
    // The page still shows the post before, or quotes another one.
    expect(at(`${row("another.example")}<h1 class="_ap3a">Other words.</h1><a href="/p/C0OTHERPOST/"><time datetime="2020-01-01T00:00:00.000Z">2020</time></a>`)).toEqual(nothing);
    expect(at(`${own}<h1 class="_ap3a">One</h1><h1 class="_ap3a">Two</h1>`)).not.toHaveProperty("caption");
  });
});

describe("a YouTube Short (FR-1082)", () => {
  const SHORT = "https://www.youtube.com/shorts/FAKEsho0001";
  const reel = (title: string, link: string, name: string) =>
    `<ytd-reel-video-renderer><yt-reel-metapanel-view-model><yt-reel-channel-bar-view-model><a href="${link}"><img alt=""></a><a href="${link}">${name}</a></yt-reel-channel-bar-view-model><yt-shorts-video-title-view-model><h2><span>${title}</span></h2></yt-shorts-video-title-view-model></yt-reel-metapanel-view-model></ytd-reel-video-renderer>`;
  const block = `<div itemscope itemid="${SHORT}" itemtype="http://schema.org/VideoObject"><meta itemprop="datePublished" content="2026-05-01T08:00:00-07:00"></div>`;
  const before = `<ytd-watch-metadata><h1><yt-formatted-string>The film watched before</yt-formatted-string></h1><ytd-channel-name><a href="/@another.channel">Another Channel</a></ytd-channel-name></ytd-watch-metadata>`;
  const at = (watch: string, shorts: string) => extractPage(page(`<ytd-app><ytd-page-manager><ytd-watch-flexy hidden="">${watch}</ytd-watch-flexy><ytd-shorts role="main">${shorts}</ytd-shorts></ytd-page-manager></ytd-app>${block}`), SHORT, selectors);

  it("has the title and channel it shows, never those of the video watched before", () => {
    const want = { platform: "youtube", kind: "video", canonicalUrl: "https://www.youtube.com/watch?v=FAKEsho0001", postId: "FAKEsho0001", handle: "coastlab.example", caption: "Herons at dawn", postedAt: "2026-05-01T08:00:00-07:00", mediaUrls: [] };
    for (const watch of ["", "<ytd-watch-metadata></ytd-watch-metadata>", before]) expect(at(watch, reel("Herons at dawn", "/@coastlab.example/shorts", "@coastlab.example"))).toEqual(want);
    const { handle: _h, caption: _c, ...bare } = want;
    expect(at(before, "")).toEqual(bare);
  });

  it("a channel without a handle gives its shown name; two Shorts at once give nothing", () => {
    const r = at(before, reel("Herons at dawn", "/channel/UCFAKEchannel00000000001", "Coast Lab"));
    expect(r).toMatchObject({ displayName: "Coast Lab", caption: "Herons at dawn" });
    expect(r).not.toHaveProperty("handle");
    const two = at("", reel("One", "/@coastlab.example/shorts", "@coastlab.example") + reel("Two", "/@another.channel/shorts", "@another.channel"));
    expect([two.caption, two.handle, two.displayName]).toEqual([undefined, undefined, undefined]);
  });

  it("a watched video is not given the title of a Short left in the background", () => {
    const doc = page(`<ytd-app><ytd-shorts hidden="">${reel("Herons at dawn", "/@coastlab.example/shorts", "@coastlab.example")}</ytd-shorts><ytd-watch-flexy>${before}</ytd-watch-flexy></ytd-app>`);
    expect(extractPage(doc, "https://www.youtube.com/watch?v=FAKEvid0001", selectors)).toMatchObject({ caption: "The film watched before", handle: "another.channel" });
  });
});

it("YouTube: a /live/ address is a video, on its own page and among a channel's links (FR-1083)", () => {
  const watch = page(`<ytd-watch-metadata><h1><yt-formatted-string>Tide, live</yt-formatted-string></h1></ytd-watch-metadata>`);
  for (const tail of ["", "/", "?si=abc"]) {
    expect(extractPage(watch, `https://www.youtube.com/live/FAKEliv0001${tail}`, selectors)).toEqual({ platform: "youtube", kind: "video", canonicalUrl: "https://www.youtube.com/watch?v=FAKEliv0001", postId: "FAKEliv0001", caption: "Tide, live", mediaUrls: [] });
  }
  expect(extractPage(watch, "https://www.youtube.com/live/short", selectors)).toMatchObject({ kind: "page" });
  const grid = page(`<ytd-rich-grid-renderer><div id="contents"><ytd-rich-item-renderer><a href="/live/FAKEliv0001">Tide</a></ytd-rich-item-renderer></div></ytd-rich-grid-renderer>`);
  expect(collectPostLinks(grid, "https://www.youtube.com/@coastlab.example/streams", selectors)).toEqual(["https://www.youtube.com/watch?v=FAKEliv0001"]);
});

describe("an Instagram post opened over a profile (FR-1084)", () => {
  const REEL = "https://www.instagram.com/reel/C0FAKEREEL3/";
  const layer = (header: string, times: string) => page(`<div role="dialog"><article role="presentation"><header>${header}</header><ul><li><h1>Words.</h1><time datetime="2026-04-01T08:00:00.000Z">4w</time></li></ul>${times}</article></div>`);
  const author = `<a role="link" href="/fieldnotes.example/">fieldnotes.example</a>`;
  const sound = `<a role="link" href="/reels/audio/1234567890/">Original audio</a>`;
  const comment = (day: string) => `<a href="/p/C0FAKEREEL3/c/18000000000000001/"><time datetime="${day}T10:00:00.000Z">1d</time></a>`;
  const own = `<a href="/fieldnotes.example/reel/C0FAKEREEL3/"><time datetime="2026-04-01T08:00:00.000Z">April 1</time></a>`;
  const at = (header: string, times: string) => extractPage(layer(header, times), REEL, selectors);

  it("keeps its author beside the link to a reel's sound, and has the post's own date, not a comment's", () => {
    expect(at(author + author + sound, comment("2026-04-02") + own)).toMatchObject({ handle: "fieldnotes.example", postedAt: "2026-04-01T08:00:00.000Z" });
  });

  it("a comment's time alone is no date of the post", () => {
    const r = at(author + sound, comment("2026-04-02"));
    expect(r.handle).toBe("fieldnotes.example");
    expect(r).not.toHaveProperty("postedAt");
  });

  it("of two accounts in the header the post's own link names the author; without one nobody is named", () => {
    const partner = `<a role="link" href="/partner.example/">partner.example</a>`;
    expect(at(author + partner, own).handle).toBe("fieldnotes.example");
    expect(at(author + partner, comment("2026-04-02"))).not.toHaveProperty("handle");
  });
});

describe("TikTok's present pages (FR-1088)", () => {
  const VIDEO = "https://www.tiktok.com/@riverwatch.example/video/7300000000000000001";
  const item = (id: string, handle: string, name: string, words: string) =>
    `<article data-e2e="recommend-list-item-container"><div id="xgwrapper-0-${id}"></div><div class="DivCreatorInfoContainer"><a href="/@${handle}"><div><p>${name}</p></div></a></div><div data-e2e="video-desc"><span>${words} </span><a href="/@friend.example">@friend.example</a></div></article>`;
  const own = item("7300000000000000001", "Riverwatch.example", "River Watch", "Counting the herons");
  const other = item("7300000000000000002", "another.example", "Another", "Other words");

  it("over a profile the words stand in no heading", () => {
    const doc = page(`<div role="dialog"><div id="xgwrapper-2-7300000000000000001"></div><span data-e2e="browser-nickname"><span>River Watch</span></span><div data-e2e="browse-video-desc"><span>Counting the herons</span></div></div>`);
    expect(extractPage(doc, VIDEO, selectors)).toMatchObject({ displayName: "River Watch", caption: "Counting the herons" });
  });

  it("opened by its own address: words and shown name of this video among several, and no date", () => {
    const want = { platform: "tiktok", kind: "video", canonicalUrl: VIDEO, postId: "7300000000000000001", handle: "riverwatch.example", displayName: "River Watch", caption: "Counting the herons @friend.example", mediaUrls: [] };
    expect(extractPage(page(own + other), VIDEO, selectors)).toEqual(want);
    expect(extractPage(page(`${own}<time datetime="2026-03-14T08:00:00Z">3-14</time>`), VIDEO, selectors)).toEqual(want);
    const r = extractPage(page(other), VIDEO, selectors, VIDEO);
    expect([r.displayName, r.caption]).toEqual([undefined, undefined]);
  });

  it("a photo post is read on the page loaded for it, and a link to another account is not its name", () => {
    const PHOTO = "https://www.tiktok.com/@riverwatch.example/photo/7300000000000000003";
    const photo = (href: string) => page(`<article data-e2e="recommend-list-item-container"><a href="${href}"><p>River Watch</p></a><div data-e2e="video-desc">Three herons</div></article>`);
    expect(extractPage(photo("/@riverwatch.example?lang=en"), PHOTO, selectors, PHOTO)).toMatchObject({ displayName: "River Watch", caption: "Three herons" });
    expect(extractPage(photo("/@another.example"), PHOTO, selectors, PHOTO)).not.toHaveProperty("displayName");
    expect(extractPage(photo("/@riverwatch.example"), PHOTO, selectors, VIDEO)).not.toHaveProperty("caption");
  });
});

it("the number of YouTube likes does not depend on the language of the page, and is never a wrong one (FR-1085)", () => {
  const likes = (label: string, shown: string) =>
    extractPage(page(`<ytd-watch-metadata><like-button-view-model><button aria-label="${label}"><div aria-hidden="true"><yt-icon></yt-icon></div><div>${shown}</div></button></like-button-view-model></ytd-watch-metadata>`), "https://www.youtube.com/watch?v=FAKEvid0001", selectors).counts?.likes;
  for (const [label, shown, want] of [
    ["like this video along with 110,191 other people", "110K", 110191],
    ["Ich mag das Video (wie auch 110.191 andere Personen)", "110.191", 110191],
    ["J’aime cette vidéo, comme 1\u202f110\u202f191 autres personnes", "1,1 M", 1110191],
    ["他 110,191 人もこの動画を高く評価しました", "11万", 110191],
    ["110,191명이 이 동영상을 좋아함", "11만", 110191],
    // Fewer than a thousand: the button itself shows the whole number.
    ["like this video along with 27 other people", "27", 27],
    ["wie auch 5 andere Personen", "5", 5],
    // Nothing whole to read: left out.
    ["like this video along with 110 thousand other people", "110K", undefined],
    ["他 11万 人", "11万", undefined],
    ["1,234万", "1,234万", undefined],
    ["mil 1,2 mil", "1,2 mil", undefined],
    ["1,10,191 other people", "1.1 lakh", undefined],
    ["12 of 110,191 people", "110K", undefined],
    ["110,191 of 200,000 people", "110K", undefined],
    ["I like this", "Like", undefined],
    // A whole-looking number before a word for thousand or million is not whole.
    ["igual que a 1.234 mil personas", "1,2 M", undefined],
    ["1.234 M", "1.234 M", undefined],
    ["1.234 tis.", "1,2 mil.", undefined],
    ["1,234 crore other people", "1.2K crore", undefined],
    ["\u092a\u0938\u0902\u0926 1,234 \u0939\u091c\u093c\u093e\u0930", "12 \u0932\u093e\u0916", undefined],
    ["1 234 \u0442\u044b\u0441.", "1,2 \u043c\u043b\u043d", undefined],
    ["1.234 Tsd. andere", "1,2 Mio.", undefined],
    ...["1.234 Tausend", "1.234 tausend", "1.234\u00a0juta", "1.234\u00a0ribu", "1.234 Juta", "1.234 Ribu", "1.234 juta lainnya", "1.234 rb", "1.234 ribu orang", "1.234 tri\u1ec7u", "1.234 ngh\u00ecn", "1.234 mi de pessoas", "1.234 mi", "1,234 \u0e1e\u0e31\u0e19", "1,234 \u0e25\u0e49\u0e32\u0e19", "1,234 \u0647\u0632\u0627\u0631", "1,234 \u0622\u0644\u0627\u0641", "1,234 \u05d0\u05dc\u05e3", "1 234 \u0445\u0438\u043b."].map((l) => [l, "1,2", undefined] as const),
    // Words that begin alike are not such words.
    ...["1 234 k\u00e4ytt\u00e4j\u00e4n kanssa", "1 234 tykk\u00e4yst\u00e4", "1.234 orang lainnya", "1.234 jin\u00fdch", "1.234 mi\u0142ych"].map((l) => [l, "1,2", 1234] as const),
    ["1 234 muuta", "1,2 t.", 1234],
    ["1.234 ki\u015fi", "1,2 B", 1234],
    ["1,234 \u0932\u094b\u0917\u094b\u0902", "1.2 \u0939\u091c\u093c\u093e\u0930", 1234],
  ] as const) expect(likes(label, shown), label).toBe(want);
});
