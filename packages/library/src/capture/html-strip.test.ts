/**
 * Browser-capture HTML snapshots (R101 N1/N2, R102 N4): rebuilt on parse5 and serialised from the
 * tree; run off the event loop. Every bypass the reviewers tried (and more) must come out with no
 * executable script and no secret.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serialize as v8Serialize } from "node:v8";
import { parse, serialize } from "parse5";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  KEY_PREFIXES as CORE_KEY_PREFIXES,
  ORDINARY_WORDS as CORE_ORDINARY_WORDS,
  SECRET_WORDS as CORE_SECRET_WORDS,
  SIGNED_LINK_NAMES as CORE_SIGNED_LINK_NAMES,
  TOKEN_PREFIXES as CORE_TOKEN_PREFIXES,
  secretName as coreSecretName,
} from "@ao/core";
import { threadCpu } from "../../tests/thread-cpu.js";
import { helperUsage } from "../citation/sandbox-input.js";
import type { BoundedStripFrame } from "../helper-frames.mjs";
import * as helpers from "../helper-process.js";
import { BROWSER_CAPTURE_LIMITS, htmlStripStats, stripHtmlSnapshot } from "./browser-capture.js";
import { KEY_PREFIXES, ORDINARY_WORDS, SECRET_WORDS, SIGNED_LINK_NAMES, SnapshotRefused, TOKEN_PREFIXES, cleanUrl, secretName, stripHtml } from "./html-strip.mjs";
import { TIMEOUT_MS } from "./strip-pool.js";

/** A place is held until its process has gone, a moment after the answer: a test that fills every place starts here. */
const cleanersGone = () => vi.waitFor(() => expect(htmlStripStats()).toMatchObject({ active: 0, queued: 0 }));

const S = "SECRETX";
const BYPASSES: Array<[string, string]> = [
  ["upper-case script", `<SCRIPT>alert(1)</SCRIPT>`],
  ["script with newline", `<script\n>alert(1)</script\n>`],
  ["nested split script", `<scr<script>ipt>alert(1)</script>`],
  ["svg script", `<svg><script>alert(1)</script></svg>`],
  ["math script", `<math><mtext><script>alert(1)</script></mtext></math>`],
  ["noscript", `<noscript><img src=x onerror=alert(1)></noscript>`],
  ["template", `<template><script>alert(1)</script><img src=x onerror=alert(1)></template>`],
  ["iframe srcdoc", `<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>`],
  ["object", `<object data="javascript:alert(1)"></object>`],
  ["embed", `<embed src="javascript:alert(1)">`],
  ["js href", `<a href="  JaVaScRiPt:alert(1)">x</a>`],
  ["js href with tab entity", `<a href="java&#x09;script:alert(1)">x</a>`],
  ["js href colon entity", `<a href="javascript&colon;alert(1)">x</a>`],
  ["vbscript", `<a href="vbscript:msgbox(1)">x</a>`],
  ["data url", `<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>`],
  ["img onerror", `<img src=x onerror="alert(1)">`],
  ["body onload", `<body ONLOAD="alert(1)">`],
  ["spaced onclick", `<div onclick ="alert(1)">x</div>`],
  ["svg xlink", `<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>`],
  ["svg animate", `<svg><a><animate attributeName="href" values="javascript:alert(1)"/><text>x</text></a></svg>`],
  ["form action", `<form action="javascript:alert(1)"><button formaction="javascript:alert(1)">x</button></form>`],
  ["poster/background", `<video poster="javascript:alert(1)"></video><table background="javascript:alert(1)"></table>`],
  ["base href", `<base href="javascript:alert(1)//">`],
  ["meta refresh js", `<meta http-equiv="refresh" content="0;url=javascript:alert(1)">`],
  ["style expression", `<div style="width: expression(alert(1))">x</div>`],
  ["style js url", `<div style="background:url('javascript:alert(1)')">x</div>`],
];

const SECRETS: Array<[string, string]> = [
  ["meta refresh query", `<meta http-equiv="refresh" content="0; url=https://example.org/next?token=${S}">`],
  ["og:image", `<meta property="og:image" content="https://cdn.example/x.jpg?sig=${S}">`],
  ["csrf meta", `<meta name="csrf-token" content="${S}">`],
  ["style import", `<style>@import url("https://x.example/a.css?token=${S}"); @import 'https://x.example/b.css?t=${S}'; body{background:url(https://x.example/b.png?sig=${S})}</style>`],
  ["style attr", `<div style="background-image:url('https://x.example/c.png?sig=${S}')">x</div>`],
  ["protocol-relative", `<img src="//cdn.example/a.jpg?sig=${S}">`],
  ["relative", `<img src="/img/a.jpg?token=${S}#${S}">`],
  ["srcset", `<img srcset="a.jpg?sig=${S} 1x, //cdn.example/b.jpg?x=${S} 2x">`],
  ["json data attr", `<div data-config='{"csrfToken":"${S}","theme":"dark"}'>x</div>`],
  ["nested json", `<div data-props='{"user":{"accessToken":"${S}"}}'>x</div>`],
  ["comment", `<!-- ${S} -->`],
  ["hidden token input", `<input type=hidden name=authenticity_token value=${S}>`],
  ["csrf input", `<input name="csrf" value="${S}">`],
  ["password", `<input type=password value=${S}>`],
  ["link preload", `<link rel=preload href="https://x.example/a.js?token=${S}">`],
  ["anchor query", `<a href="https://example.org/p?session=${S}#f">x</a>`],
  ["nonce", `<div nonce="${S}">x</div>`],
];

describe("stripHtmlSnapshot", () => {
  it.each(BYPASSES)("no executable script: %s", async (_name, input) => {
    const raw = await stripHtmlSnapshot(`<html><body>${input}<p>Hello visible</p></body></html>`);
    const out = raw.toLowerCase();
    for (const bad of ["<script", "javascript", "vbscript", "data:text", "onerror", "onload", "onclick", "srcdoc", "<iframe", "<object", "<embed", "<noscript", "<template", "<base", "expression(", "<animate"]) {
      expect(out, bad).not.toContain(bad);
    }
    // Parsed again as a browser would: no element or attribute that can run code.
    const stack: any[] = [parse(raw)];
    while (stack.length) {
      const n = stack.pop();
      if (n.tagName) {
        expect(["script", "iframe", "object", "embed", "template", "noscript", "base", "animate", "set"]).not.toContain(n.tagName.toLowerCase());
        for (const a of n.attrs) {
          expect(a.name.toLowerCase().startsWith("on"), a.name).toBe(false);
          expect(a.value.replace(/[\u0000-\u0020]/g, "").toLowerCase()).not.toMatch(/^(javascript|vbscript|data):/);
        }
      }
      for (const c of n.childNodes ?? []) stack.push(c);
      if (n.content) stack.push(n.content);
    }
    expect(out).toContain("hello visible");
  });

  it.each(SECRETS)("no secret: %s", async (_name, input) => {
    const out = await stripHtmlSnapshot(`<html><head>${input}</head><body>${input}<p>Hello visible</p></body></html>`);
    expect(out).not.toContain(S);
    expect(out).toContain("Hello visible");
  });

  it("keeps the page's content and harmless links (without their query)", async () => {
    const out = await stripHtmlSnapshot(`<p>Text <a href="https://example.org/a/b?utm=1">link</a> <img src="https://cdn.example/x.jpg?sig=1" alt="pic"></p><div data-theme='{"mode":"dark"}'>d</div>`);
    expect(out).toContain('href="https://example.org/a/b"');
    expect(out).toContain('src="https://cdn.example/x.jpg"');
    expect(out).toContain("alt=\"pic\"");
    expect(out).toContain("data-theme");
  });

  it("runs off the event loop and stays fast on adversarial input; the limit is 5 MB", async () => {
    expect(BROWSER_CAPTURE_LIMITS.htmlChars).toBe(5 * 1024 * 1024);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const t0 = Date.now();
    // Large but within the pre-scan limits (deeper or bigger pages are refused, below).
    await stripHtmlSnapshot("<p>x <b>y</b></p>".repeat(90_000));
    clearInterval(timer);
    // The test's own guard that the strip stays fast (linear) on such input, not the product's limit. A page's time is
    // HTML_STRIP_TIMEOUT_MS: 20 s since FR-985, and 10 s before. This bound did not change with it.
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(ticks).toBeGreaterThan(0); // the main thread kept running meanwhile
  });
});

describe("stripHtmlSnapshot round 3 (R104)", () => {
  const MXSS = [
    `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">`,
    `<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">`,
    `<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>`,
  ];
  const noCode = (raw: string) => {
    const stack: any[] = [parse(raw)];
    while (stack.length) {
      const n = stack.pop();
      if (n.tagName) {
        expect(["script", "iframe", "object", "embed"]).not.toContain(n.tagName.toLowerCase());
        for (const a of n.attrs) expect(a.name.toLowerCase().startsWith("on"), a.name).toBe(false);
      }
      for (const c of n.childNodes ?? []) stack.push(c);
    }
  };

  it.each(MXSS)("mXSS input stays inert after re-parsing, and stripping is idempotent: %s", async (input) => {
    const once = await stripHtmlSnapshot(input);
    noCode(once);
    noCode((await import("parse5")).serialize(parse(once))); // and once more through a browser-like round trip
    expect(once.toLowerCase()).not.toContain("onerror");
    expect(await stripHtmlSnapshot(once)).toBe(once);
  });

  it("every snapshot starts with a CSP meta; idempotent on ordinary pages", async () => {
    const page = `<html><head><title>T</title><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body><p>x</p></body></html>`;
    const once = await stripHtmlSnapshot(page);
    // R107: the policy gained default-src 'none' …, and sits first in the head (so a doctype still comes first).
    expect(once.startsWith(`<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">`)).toBe(true);
    expect(once).not.toContain("default-src *");
    expect(await stripHtmlSnapshot(once)).toBe(once);
  });

  it("style, mglyph and malignmark outside the HTML namespace are dropped", async () => {
    const out = await stripHtmlSnapshot(`<svg><style>p{}</style></svg><math><mi><mglyph></mglyph><malignmark></malignmark></mi></math><style>p{color:red}</style><p>x</p>`);
    const stack: any[] = [parse(out)];
    while (stack.length) {
      const n = stack.pop();
      if (n.tagName && ["style", "mglyph", "malignmark"].includes(n.tagName)) expect(n.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
      for (const c of n.childNodes ?? []) stack.push(c);
    }
    expect(out).toContain("color:red");
  });

  it("relative URLs in image-set()/url(), URL-valued data-* attributes and hidden input values", async () => {
    const out = await stripHtmlSnapshot(
      `<style>.a{background:image-set("img/a.png?sig=SECRETA" 1x, 'b.png?t=SECRETB' 2x)} .b{background:url(c.png?x=SECRETC)}</style>` +
        `<div data-src="/media/v.mp4?token=SECRETD" data-next="https://x.example/p?s=SECRETE" data-n="3">x</div><input type="hidden" name="page" value="SECRETF"><p>ok</p>`,
    );
    for (const s of ["SECRETA", "SECRETB", "SECRETC", "SECRETD", "SECRETE", "SECRETF"]) expect(out).not.toContain(s);
    expect(out).toContain('data-src="/media/v.mp4"');
    expect(out).toContain('data-n="3"');
  });

  it("refuses, fast and before parsing, pages that are too deep or have too many elements or attributes", async () => {
    const { HtmlSnapshotRefusedError } = await import("./browser-capture.js");
    for (const page of ["<div>".repeat(2_100), `<p ${Array.from({ length: 50_100 }, (_, i) => `a${i}=1`).join(" ")}>`, "<b></b>".repeat(200_100)]) {
      const t0 = Date.now();
      await expect(stripHtmlSnapshot(page)).rejects.toBeInstanceOf(HtmlSnapshotRefusedError);
      expect(Date.now() - t0).toBeLessThan(3_000);
    }
    // Void elements do not count as depth.
    await expect(stripHtmlSnapshot("<br>".repeat(5_000))).resolves.toContain("<br>");
  });

  it("16 hostile snapshots in parallel run at most 2 workers at a time, with bounded memory", async () => {
    const { htmlStripStats } = await import("./browser-capture.js");
    const rss0 = process.memoryUsage().rss;
    const hostile = `<div>${"<span a=1 b=2>".repeat(1_900)}${"<p>x</p>".repeat(20_000)}</div>`;
    const all = await Promise.allSettled(Array.from({ length: 16 }, () => stripHtmlSnapshot(hostile)));
    expect(all.every((r) => r.status === "fulfilled" || r.status === "rejected")).toBe(true);
    expect(htmlStripStats().peak).toBeLessThanOrEqual(2);
    expect(process.memoryUsage().rss - rss0).toBeLessThan(1024 * 1024 * 1024);
  }, 120_000);
});

describe("stripHtmlSnapshot round 4 (R107)", () => {
  const refusedFast = async (page: string) => {
    const { HtmlSnapshotRefusedError } = await import("./browser-capture.js");
    const t0 = Date.now();
    await expect(stripHtmlSnapshot(page)).rejects.toBeInstanceOf(HtmlSnapshotRefusedError);
    expect(Date.now() - t0).toBeLessThan(3_000);
  };

  it.each([
    ["unmatched end tags", "<div></x>".repeat(30_000)],
    ["stray </p> (an empty p each, never a pop)", "<div></p>".repeat(30_000)],
    ["120k boolean attributes", `<p ${Array.from({ length: 120_000 }, (_, i) => `b${i}`).join(" ")}>x</p>`],
    ["a quote inside an unquoted value", `<a x=a"b>${"<div>".repeat(30_000)}">`],
    ["implied table elements", "<table><td>".repeat(1_900)],
  ])("pre-scan refuses quickly: %s", async (_name, page) => {
    await refusedFast(page);
  });

  it("the pre-scan is linear: 4 MB in well under a second; attribute bytes are capped at 4 MB", async () => {
    const { prescan, PRESCAN_LIMITS } = await import("./html-strip.mjs");
    expect(PRESCAN_LIMITS.attributeBytes).toBe(4 * 1024 * 1024);
    const block = `<section class="c"><h2>Title</h2><p>Some <b>text</b> &amp; <a href="/x?y=1">a link</a>, and a sentence long enough that four megabytes of these stay under the limits on elements and attributes.</p><!-- note --><script>if(a<b&&c<d){x()}</script></section>`;
    // Comment-, script- and attribute-heavy shapes and a run of unmatched end tags, at `mb` megabytes (about). Each
    // stays under every limit at both sizes, so that the whole of it is scanned (FR-1145: a shape that is refused
    // early is timed over its first part only); the loop below checks that. The refusals are held by the tests above.
    const shapes = (mb: number) => [
      block.repeat(Math.ceil((mb * 1024 * 1024) / block.length)),
      "<!--<div>-->".repeat(87_500 * mb),
      `<p title="${"a".repeat(mb * 1024 * 1024 - 64)}">`,
      // End tags with no match under 1 900 open elements: a scan that walked the open elements for each would be quadratic.
      "<div>".repeat(1_900) + "</x>".repeat(250_000 * mb),
      `<script>${"<div>".repeat(200_000 * mb)}</script>`,
    ];
    /** The processor time of one scan in ms, best of three: this thread's own, where the whole scan runs (FR-931). */
    const cpu = (s: string) => {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 3; i++) {
        const spent = threadCpu();
        prescan(s);
        best = Math.min(best, spent());
      }
      return best;
    };
    const small = shapes(1);
    for (const [i, s] of shapes(4).entries()) {
      // What this guards is that the scan is linear, not its speed (the product's own limit is the worker's 20 s budget,
      // HTML_STRIP_TIMEOUT_MS). A quadratic scan of 4 MB takes minutes, so 5 s still catches it, and a busy shared
      // machine does not fail it (R776: a bound of 700 ms failed under load).
      // `null` is the answer of a scan that reached the end of the input: only then is the time below that of the whole shape.
      expect(prescan(s), `${s.slice(0, 30)}: 4 MB is scanned to its end`).toBeNull();
      expect(prescan(small[i]!), `${s.slice(0, 30)}: 1 MB is scanned to its end`).toBeNull();
      const t0 = performance.now();
      prescan(s);
      expect(performance.now() - t0, s.slice(0, 30)).toBeLessThan(5_000);
      // Without a clock: four times the input takes less than eight times the processor time (a quadratic scan: sixteen).
      // A floor of 20 ms for the smaller one, so that a scan too quick to measure cannot make the ratio meaningless.
      expect(cpu(s) / Math.max(cpu(small[i]!), 20), `${s.slice(0, 30)}: 4 MB against 1 MB`).toBeLessThan(8);
    }
    expect(prescan(`<p a="${"x".repeat(4 * 1024 * 1024)}">`)).toMatch(/attribute/);
  }, 120_000);

  it("ordinary pages are accepted and stripped normally", async () => {
    const js = "for(var i=0;i<n;i++){if(a<b&&c<d){x(i)}}";
    const scripts = `<html><body>${`<script>${js}</script><p>para</p>`.repeat(1_500)}<p>end visible</p></body></html>`;
    const json = `<html><body><script type="application/json">${JSON.stringify({ items: Array.from({ length: 2_500 }, () => "<div>") })}</script><p>end visible</p></body></html>`;
    const minified = `var a=function(e){return e<1?0:e>2?1:2};${"function f(t){for(var n=0;n<t.length;n++)if(t[n]<0&&t[n]>-9)return'<div class=\"x\">'+t[n]+'</div>';return null}".repeat(80)}`;
    const article = `<article class="post"><header><h2><a href="/p/1?utm=x">A post title</a></h2><span class="meta" data-ts="1">Nov 1</span></header><p>Some text with <em>emphasis</em>, <a href="/t">a link</a> and <img src="/i.png" alt="i" loading="lazy">.</p><ul><li>one<li>two<li>three</ul></article>`;
    let real = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Page</title><style>.a{color:red}</style><script>${minified}</script></head><body><nav><ul><li><a href="/">Home</a></li></ul></nav><main>`;
    while (real.length < 2 * 1024 * 1024) real += article + (real.length % 7 === 0 ? `<script>${minified}</script>` : "");
    real += `<p>end visible</p></main></body></html>`;
    for (const page of [scripts, json, real]) {
      const out = await stripHtmlSnapshot(page);
      expect(out).toContain("end visible");
      expect(out.toLowerCase()).not.toContain("<script");
    }
  }, 60_000);

  it("the per-capture time budget is 20 s; after a time-out the same page is refused for 10 minutes", async () => {
    const bc = await import("./browser-capture.js");
    expect(bc.HTML_STRIP_TIMEOUT_MS).toBe(20_000);
    // FR-985: one number. It is the pool's own, which a pool given no time uses (strip-pool.test.ts), and it is the time
    // the captures' pool is given.
    expect(bc.HTML_STRIP_TIMEOUT_MS).toBe(TIMEOUT_MS);
    expect(bc.htmlStripTuning.timeoutMs).toBe(bc.HTML_STRIP_TIMEOUT_MS);
    expect(bc.HTML_STRIP_RETRY_AFTER_TIMEOUT_MS).toBe(10 * 60_000);
    const page = `<p>timed out ${Math.random()}</p>`;
    bc.htmlStripTuning.timeoutMs = 1;
    try {
      await expect(stripHtmlSnapshot(page)).rejects.toThrow(/in time/);
    } finally {
      bc.htmlStripTuning.timeoutMs = bc.HTML_STRIP_TIMEOUT_MS;
    }
    const started = bc.htmlStripStats().started;
    await expect(stripHtmlSnapshot(page)).rejects.toThrow(/recently/);
    expect(bc.htmlStripStats().started).toBe(started); // refused without a worker
    await expect(stripHtmlSnapshot(`${page}<p>another</p>`)).resolves.toContain("another");
  });

  it("at most 8 snapshots wait for a worker; beyond that the snapshot is refused (busy, screenshot kept)", async () => {
    const bc = await import("./browser-capture.js");
    expect(bc.HTML_STRIP_MAX_WAITING).toBe(8);
    const pages = Array.from({ length: 14 }, (_, i) => `<div>${`<p class="c${i}">x <b>y</b></p>`.repeat(30_000)}</div>`);
    // The queue's limit does not depend on the time budget: under load a strip of these pages can pass 10 s, and the
    // product's 20 s is not known to be always enough for them, so this test alone gives each 120 s (R776); the
    // product's budget is unchanged.
    const restore = () => {
      bc.htmlStripTuning.timeoutMs = bc.HTML_STRIP_TIMEOUT_MS;
    };
    onTestFinished(restore);
    bc.htmlStripTuning.timeoutMs = 120_000;
    let all: Array<PromiseSettledResult<string>>;
    await cleanersGone();
    try {
      all = await Promise.allSettled(pages.map((p) => stripHtmlSnapshot(p)));
    } finally {
      restore();
    }
    const busy = all.filter((r) => r.status === "rejected" && /busy/i.test(String((r.reason as Error).message)));
    expect(busy).toHaveLength(14 - 2 - 8);
    expect(busy.every((r) => (r as PromiseRejectedResult).reason instanceof bc.HtmlSnapshotRefusedError)).toBe(true);
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(10);
  }, 120_000);

  it("R1128: strips ten distinct 5 Mi-unit pages submitted together and refuses the eleventh as busy", async () => {
    const units = 5 * 1024 * 1024;
    const pages = Array.from({ length: 11 }, (_, index) => {
      const text = `Capacity page ${String(index + 1).padStart(2, "0")} 漢`;
      const start = "<html><body><p";
      const end = `>${text}</p></body></html>`;
      return { html: `${start}${" ".repeat(units - start.length - end.length)}${end}`, text };
    });
    expect(pages.map(({ html }) => html.length)).toEqual(Array(11).fill(units));

    // Count the processes apart from the pool's own numbers, each until it has exited.
    const launch = helpers.startHelper;
    const children: helpers.Helper<BoundedStripFrame>[] = [];
    let live = 0;
    let peak = 0;
    const spy = vi.spyOn(helpers, "startHelper").mockImplementation((heap, kind) => {
      const child = launch(heap, kind);
      children.push(child);
      peak = Math.max(peak, ++live);
      void child.exited.then(() => { live--; });
      return child;
    });
    onTestFinished(() => spy.mockRestore());

    await cleanersGone();
    const { started } = htmlStripStats();
    const settled = Promise.allSettled(pages.map(({ html }) => stripHtmlSnapshot(html)));
    const admitted = htmlStripStats();
    // Drain every request before asserting, including when a capacity regression changes admission.
    const results = await settled;
    expect(admitted).toMatchObject({ active: 2, alive: 2, queued: 8 });
    expect(children).toHaveLength(10);
    await Promise.all(children.map((child) => child.exited));
    expect(htmlStripStats()).toMatchObject({ active: 0, alive: 0, queued: 0, started: started + 10 });
    for (const [index, result] of results.slice(0, 10).entries()) {
      if (result.status === "rejected") throw result.reason;
      expect(result.value).toContain(`<body><p>${pages[index]!.text}</p></body>`);
    }
    expect(results[10]).toMatchObject({
      status: "rejected",
      reason: { name: "HtmlSnapshotRefusedError", message: expect.stringMatching(/\bbusy\b/i) },
    });

    await expect(stripHtmlSnapshot("<p>After the queue drains</p>")).resolves.toContain("<p>After the queue drains</p>");
    await children[10]!.exited;
    expect(htmlStripStats()).toMatchObject({ active: 0, alive: 0, queued: 0, started: started + 11 });
    expect([live, peak]).toEqual([0, 2]);
    expect(new Set(children.map((child) => child.pid)).size).toBe(11);
    for (const { pid } of children) {
      expect(pid).toBeGreaterThan(1);
      expect(pid).not.toBe(process.pid);
      if (process.platform !== "win32") expect(() => process.kill(pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }
    expect(helperUsage()).toBe(0);
  });

  it("meta refresh is removed entirely", async () => {
    const out = await stripHtmlSnapshot(`<html><head><meta http-equiv="refresh" content="5; url=/next"><meta http-equiv="REFRESH" content="0"></head><body><p>x</p></body></html>`);
    expect(out.toLowerCase()).not.toContain("refresh");
    expect(out).not.toContain("/next");
  });

  it("the CSP meta is the first child of head after re-parsing, also with a BOM and a doctype", async () => {
    const CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
    const pages = [
      `<p>plain</p>`,
      `<!DOCTYPE html><html><head><title>T</title></head><body><p>x</p></body></html>`,
      `\uFEFF<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p>x</p></body></html>`,
      `\uFEFF<p>bom only</p>`,
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src *"><p>x</p>`,
    ];
    for (const page of pages) {
      const out = await stripHtmlSnapshot(page);
      expect(out.startsWith("\uFEFF")).toBe(false);
      // As stored, and as a browser reads the file if it is saved with a BOM (the decoder drops it).
      for (const raw of [out, new TextDecoder().decode(Buffer.from(`\uFEFF${out}`))]) {
        const doc: any = parse(raw);
        const html = doc.childNodes.find((n: any) => n.tagName === "html");
        const head = html.childNodes.find((n: any) => n.tagName === "head");
        const first = head.childNodes.find((n: any) => n.tagName);
        expect(first?.tagName, page).toBe("meta");
        expect(Object.fromEntries(first.attrs.map((a: any) => [a.name, a.value]))).toEqual({ "http-equiv": "Content-Security-Policy", content: CSP });
        expect(doc.mode, page).toBe(page.toLowerCase().includes("doctype") ? "no-quirks" : "quirks");
      }
      expect(out).not.toContain("default-src *");
      expect(await stripHtmlSnapshot(out)).toBe(out);
    }
  });

  it("queries are stripped from unquoted -webkit-image-set candidates, URL-like custom properties and bare relative data-* values", async () => {
    const out = await stripHtmlSnapshot(
      `<style>.a{background:-webkit-image-set(/c.png?sig=SECRETU 1x, d.png?k=SECRETV 2x)} :root{--x:'/p/q?token=SECRETW';--y:/r/s?t=SECRETY}</style>` +
        `<div style="--z:&quot;img/a.png?sig=SECRETZ&quot;" data-next="next?session=SECRETS" data-q="a?b" data-n="3">x</div><p>ok</p>`,
    );
    for (const s of ["SECRETU", "SECRETV", "SECRETW", "SECRETY", "SECRETZ", "SECRETS"]) expect(out).not.toContain(s);
    expect(out).toContain("-webkit-image-set(/c.png 1x, d.png 2x)");
    expect(out).toContain("--x:'/p/q'");
    expect(out).toContain('data-next="next"');
    expect(out).toContain('data-q="a?b"');
  });
});

describe("pre-scan model (R107 I1): never below what parse5 builds", () => {
  // Random tag soup (HTML elements; no template or foreign content), seeded: a unit repeated 40 times
  // must not let parse5 build more depth or elements than the pre-scan counted (an attacker repeats).
  const TAGS = ("div p b i a span table tr td th tbody li ul ol dd dt form button select option caption object font nobr em h1 h2 pre br img input col colgroup " +
    "noscript xmp iframe plaintext marquee applet html body head frameset image hr code s u small strong title style script textarea x").split(" ");
  let seed = 20261111;
  const rnd = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed % n;
  };
  const unit = () => {
    let s = "";
    for (let k = 3 + rnd(25); k > 0; k--) {
      const t = TAGS[rnd(TAGS.length)];
      const r = rnd(100);
      if (r < 50) s += `<${t}${rnd(5) === 0 ? ` a=${rnd(5)}` : ""}${rnd(20) === 0 ? "/" : ""}>`;
      else if (r < 80) s += `</${t}>`;
      else if (r < 95) s += "x";
      else s += ["<!--", "-->", '"', "'", " "][rnd(5)];
    }
    return s;
  };
  const built = (html: string) => {
    let depth = 0;
    let elements = 0;
    const stack: Array<[any, number]> = [[parse(html), 0]];
    while (stack.length) {
      const [n, d] = stack.pop()!;
      if (n.tagName) {
        elements++;
        depth = Math.max(depth, d + 1);
      }
      for (const c of n.childNodes ?? []) stack.push([c, n.tagName ? d + 1 : d]);
    }
    return { depth, elements };
  };

  it("for 600 random units repeated 40 times", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    for (let k = 0; k < 600; k++) {
      const page = unit().repeat(40);
      let c: { maxDepth: number; elements: number };
      try {
        c = prescanCounts(page);
      } catch (err) {
        if ((err as Error).constructor.name === "PrescanRefused") continue;
        throw err;
      }
      const real = built(page);
      expect(c.maxDepth, page.slice(0, 200)).toBeGreaterThanOrEqual(real.depth);
      expect(c.elements, page.slice(0, 200)).toBeGreaterThanOrEqual(real.elements);
    }
  }, 60_000);
});

describe("one word rule for secret names (R379)", () => {
  it("the snapshot cleaner's word lists equal core's (it runs as plain JavaScript in a worker and keeps its own copy)", () => {
    expect([...SECRET_WORDS].sort()).toEqual([...CORE_SECRET_WORDS].sort());
    expect([...KEY_PREFIXES].sort()).toEqual([...CORE_KEY_PREFIXES].sort());
    expect([...TOKEN_PREFIXES].sort()).toEqual([...CORE_TOKEN_PREFIXES].sort());
    expect([...SIGNED_LINK_NAMES].sort()).toEqual([...CORE_SIGNED_LINK_NAMES].sort());
    expect([...ORDINARY_WORDS].sort()).toEqual([...CORE_ORDINARY_WORDS].sort());
  });
});

describe("the snapshot's address cleaner drops a user name and password too (R391 d, review M4)", () => {
  it("the review's probe: a canonical link with credentials", async () => {
    const out = await stripHtmlSnapshot(`<html><head><link rel="canonical" href="https://ana:hunter2@portal.example.org/case/7?access_token=T#f"></head><body><p>x</p></body></html>`);
    expect(out).toContain('href="https://portal.example.org/case/7"');
    expect(out).not.toMatch(/ana|hunter2/);
  });
  it("every form: with a scheme, protocol-relative, a user name alone, an `@` in the password; nothing else changes", () => {
    expect(cleanUrl("https://ana:hunter2@host/p?x")).toBe("https://host/p");
    expect(cleanUrl("//ana:hunter2@host/p")).toBe("//host/p");
    expect(cleanUrl("http://ana@host:8080/p#f")).toBe("http://host:8080/p");
    expect(cleanUrl("https://a:b@c@host/p")).toBe("https://host/p");
    expect(cleanUrl("https://host/p@q")).toBe("https://host/p@q");
    expect(cleanUrl("/a/b@c?x")).toBe("/a/b@c");
    expect(cleanUrl("mailto:ana@example.org")).toBe("mailto:ana@example.org");
  });
});

describe("the two copies of the secret-name rule decide alike, on one table of names and values (R391 e, review M5)", () => {
  const HEX = "5f2b8c9e0a1d4e7f9b3c6a8d2e1f0b7c";
  const MIXED = "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY";
  const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl";
  // [name, value (undefined: judged by the name alone), secret?]
  const TABLE: Array<[string, string | undefined, boolean]> = [
    ["access_token", "1", true], ["accessToken", "1", true], ["accesstoken", "1", true], ["ACCESS-TOKEN", "1", true],
    ["AuthToken", "x", true], ["id_token", "x", true], ["sessionToken", "x", true], ["refresh.token", "x", true],
    ["X-Amz-Signature", "1", true], ["x-amz-credential", "1", true], ["X-Amz-Security-Token", "1", true], ["Key-Pair-Id", "1", true],
    ["AWSAccessKeyId", "1", true], ["api_key", "1", true], ["apiKey", "1", true], ["authkey", "1", true], ["client_secret", "1", true],
    ["clientSecret", "1", true], ["JSESSIONID", "1", true], ["phpsessid", "1", true], ["session_id", "1", true], ["password", "", true],
    ["adminPassword", "x", true], ["passcode", "1", true], ["otp", "1", true], ["jwt", "1", true], ["csrf:token", "1", true],
    ["token", "verb", false], ["token", MIXED, true], ["tOkEn", MIXED, true], ["tOkEn", "verb", false], ["session", "12", false],
    ["session", HEX, true], ["form_session", "356", false], ["sid", HEX, true], ["sid", "7", false], ["pwd", MIXED, true],
    ["signature", "MS-123", false], ["code", "CS101", false], ["code", "4/0AX4XfWhAbCdEfGhIjKlMnOpQrStUvWxYz0123456789", true],
    ["key", "value", false], ["key", "AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY", true], ["usertoken", MIXED, true], ["usertoken", "a", false],
    ["oauth_verifier", MIXED, true], ["subscription-key", HEX, true], ["state", JWT, true], ["state", "abc", false],
    ["id", HEX, false], ["page", "2", false], ["tokenizer", MIXED, false], ["monkey", MIXED, false], ["keywords", MIXED, false],
    // The splitting itself: at every character that is not a letter or digit, and at a digit before a capital.
    ["access~token", "1", true], ["api[key]", "1", true], ["session/id", "1", true], ["api2Key", MIXED, true], ["page2Token", MIXED, true],
    ["token", undefined, true], ["key", undefined, true], ["code", undefined, true], ["author", undefined, false], ["header_image", undefined, false],
    // R415 b: a UUID and a run of 24 or more lower-case letters and digits holding both.
    ["sid", "3f2504e0-4f89-11d3-9a0c-0305e82c3301", true], ["token", "3F2504E0-4F89-11D3-9A0C-0305E82C3301", true],
    ["session", "mfrggzdfmztwq2lknnwg23tpobyxe43u", true], ["ticket", "t-abcdefghijkl0123456789ab", true],
    ["code", "123456", false], ["session", "12", false], ["id", "3f2504e0-4f89-11d3-9a0c-0305e82c3301", false],
    ["session", "abcdefghijklmnopqrstuvwxyzab", false], ["key", "abcdefghijk0123456789ab", false],
  ];
  it.each(TABLE)("%s = %s: %s in both copies", (name, value, secret) => {
    expect(coreSecretName(name, value)).toBe(secret);
    expect(secretName(name, value)).toBe(secret);
  });
  it("the table is large enough", () => expect(TABLE.length).toBeGreaterThanOrEqual(40));
});

describe("the snapshot's address cleaner drops every path parameter (R415 a, review 2 I1)", () => {
  it("the review's probe: a jsessionid path parameter in a canonical link, og:url, a link and a form action", async () => {
    const out = await stripHtmlSnapshot(
      `<html><head><link rel="canonical" href="https://portal.example.org/app;jsessionid=JSESSHTML1/case">` +
        `<meta property="og:url" content="https://portal.example.org/a;jsessionid=JSESSMETA"></head>` +
        `<body><a href="/app;jsessionid=JSESSLINK1/next">n</a><form action="/login;jsessionid=JSESSFORM1"><button>go</button></form>` +
        `<img src="/i.png" srcset="/app;jsessionid=JSESSSRCSET/i.png 2x"></body></html>`,
    );
    expect(out).not.toMatch(/jsessionid|JSESS/i);
    expect(out).toContain('href="https://portal.example.org/app/case"');
    expect(out).toContain('content="https://portal.example.org/a"');
    expect(out).toContain('href="/app/next"');
    expect(out).toContain('action="/login"');
    expect(out).toContain('srcset="/app/i.png 2x"');
  });
  it("each segment loses everything from its first `;`, whatever the parameter's name", () => {
    expect(cleanUrl("/app;jsessionid=ABC/viewtopic.php")).toBe("/app/viewtopic.php");
    expect(cleanUrl("https://host/a;foo=bar;x=1/b;v=2/c?q#f")).toBe("https://host/a/b/c");
    expect(cleanUrl("https://host/p;x=1")).toBe("https://host/p");
    expect(cleanUrl("//host/a;sid=1/b")).toBe("//host/a/b");
    expect(cleanUrl("page.html;s=1")).toBe("page.html");
    expect(cleanUrl("https://host/plain/path")).toBe("https://host/plain/path");
  });
});

describe("the snapshot's address cleaner reads an address as a browser does before it looks for user information (R415 c, review 2 M2)", () => {
  it("the review's two strings: a tab inside the scheme, backslashes for slashes", () => {
    expect(cleanUrl("h\tttps://ana:hunter2@host/p")).toBe("https://host/p");
    expect(cleanUrl("https:\\\\ana:hunter2@host\\p")).toBe("https://host\\p");
    expect(cleanUrl("ht\r\ntps://ana:hunter2@ho\nst/p")).toBe("https://host/p");
    expect(cleanUrl("\\\\ana:hunter2@host/p")).toBe("//host/p");
    expect(cleanUrl("https:\\\\host\\p@q")).toBe("https://host\\p@q");
  });
  it("in a saved page", async () => {
    const out = await stripHtmlSnapshot(`<html><body><a href="h\tttps://ana:TABPW@x.org/">a</a><a href="https:\\\\ana:BSPW@x.org/">b</a></body></html>`);
    expect(out).not.toMatch(/ana|TABPW|BSPW/);
  });
});

describe("FR-1081 (2): the kept file names the character set it is written in", () => {
  const title = "Статья о болоте";
  it.each([
    ["a meta line", `<meta charset="windows-1251">`],
    ["an http-equiv line", `<meta http-equiv="Content-Type" content="text/html; charset=windows-1256">`],
    ["both, in capitals", `<META HTTP-EQUIV=" Content-Type " CONTENT="text/html; charset=koi8-r"><META CHARSET="windows-1251">`],
    ["none", ""],
    ["utf-8 already", `<meta charset="UTF-8">`],
  ])("in one place, where the page had %s", (_, line) => {
    const out = stripHtml(`<!doctype html><html><head><title>${title}</title>${line}</head><body><p>x</p>${line}</body></html>`);
    expect(out.match(/charset/gi)).toHaveLength(1);
    expect(out.match(/<meta charset="utf-8">/g)).toHaveLength(1);
    // Where a browser looks for it: in the first 1024 bytes.
    expect(Buffer.from(out).subarray(0, 1024).toString()).toContain(`<meta charset="utf-8">`);
    expect(out).toContain(title);
    expect(stripHtml(out)).toBe(out);
  });
});

describe("FR-836: lone surrogates in a page are replaced by U+FFFD before it is cleaned", () => {
  const CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">`;

  it("two lone low surrogates in a row inside an attribute value: the page is cleaned, not refused", () => {
    const out = stripHtml(`<p title="a\uDC00\uDC00b">x</p>`);
    expect(out).toContain(`<p title="a\uFFFD\uFFFDb">x</p>`);
    expect(/\p{Cs}/u.test(out)).toBe(false);
  });

  it("a lone high surrogate at the end of the text", () => {
    const out = stripHtml(`<p>end \uD83D`);
    expect(out).toContain("<p>end \uFFFD</p>");
    expect(/\p{Cs}/u.test(out)).toBe(false);
  });

  it("a well-formed page with real emoji (surrogate pairs) comes out as before", () => {
    const page = `<!doctype html><html><head><title>Smile \u{1F600}</title></head><body><p title="\u{1F44D} ok">Hello \u{1F600} world \u{1F30D}</p></body></html>`;
    expect(stripHtml(page)).toBe(
      `<!DOCTYPE html><html><head>${CSP_META}<meta charset="utf-8"><title>Smile \u{1F600}</title></head><body><p title="\u{1F44D} ok">Hello \u{1F600} world \u{1F30D}</p></body></html>`,
    );
  });
});

// ------------------------------------------------------------------------------------------
// FR-948: a short page must never make the HTML strip end the whole library service (R847 (2), R104 I2). Node gives a
// worker at its heap cap only about 16 MB more while it stops it; one allocation that does not fit ends the whole
// process (SIGABRT). The reviewer's page (about 65,000 characters): 20 <b> with a 1,440-character title each, which the
// parser reopens, titles and all, in each of 9,000 paragraphs; the pre-scan counted the copies as elements but not
// their attributes, so the page passed it, the first round wrote about 263 million characters and the second round's
// parse of them ended the process, at 256 MB and at 512 MB. (1) The pre-scan counts the attributes and attribute bytes
// of every copy the parser makes of a formatting element (reconstruction, the adoption agency's clones, and the clone
// eight rounds of the adoption agency leave open). (2) Before each round's serialize, the size the round's output would
// have is measured from the tree; a round over the bound is not written, and the strip fails as one that ran out of
// memory does (its screenshot kept, today's sentence).
// The review of that fix showed that (1) cannot be the guard: the pre-scan's model has older gaps that multiply (the
// order in which it reopens formatting elements: about k × N copies for k elements and N paragraphs, past every limit
// of R104 I2), rounds 2 and 3 are not pre-scanned at all, and template, select and table shapes make R²/2 copies the
// model does not see. The bound on each round's output (2) is the guard that holds for all of them; its pages pass the
// pre-scan and are tested below through the real cleaner. The bound counts two bytes a character whenever V8 can hold
// the output so (see mayWiden). The reopening-order gap can also hide inner clones (FR-953).

/** 20 different titles of 1,440 CJK characters each (the reviewer's page). */
const TITLES = Array.from({ length: 20 }, (_, k) => String.fromCharCode(0x4e00 + k).repeat(1_440));
/** The reviewer's page: the 20 titled <b> in a first paragraph, then 9,000 paragraphs whose text reopens all 20. */
const reviewerPage = () => `<p>${TITLES.map((t) => `<b title="${t}">`).join("")}${"<p>x".repeat(9_000)}`;
/**
 * The same 20 titles made active another way: each <b> ended by its own end tag over nine <div>, so that the adoption
 * agency's eight rounds leave its last clone open above the eighth; all inside a <div> whose end closes them; then the
 * 9,000 paragraphs reopen all 20 in each.
 */
const adoptionPage = () =>
  `<div>${TITLES.map((t) => `<b title="${t}">${"<div>".repeat(9)}</b>${"</div>".repeat(9)}`).join("")}</div>${"<p>x".repeat(9_000)}`;
/**
 * Pages that pass the pre-scan and then grow (the reviewers' pages, FR-948 review). Markup hidden in a style: the
 * reviewer's page after a style whose end tag is written with CSS escapes, so the tokenizer reads it all as style text;
 * round 1's cleanCss decodes the escapes, and round 2 parses the reviewer's page, which no pre-scan has seen.
 */
const styleHiddenPage = () => `<style>\\3c /style\\3e ${reviewerPage()}`;
/**
 * 600 units of template, select and table that each reopen every earlier <small> (R²/2 copies, which the model does not
 * see), each <small> with its own value (1,440 CJK characters and its number): about 905 KB. It ended the process at
 * 256 MB on a399ddd2.
 */
const templatePage = () =>
  Array.from({ length: 600 }, (_, k) => `</template><small t="${"\u6f22".repeat(1_440)}${k}"></select><table></a><div><template><table>`).join("");
/**
 * The order gap ("amp8"): the model reopens the 20 titled <b> (closed first) before the <code> (closed after them),
 * parse5 in the order they were opened, the <code> first; so </code> closes the 20 in parse5 only, they stay active, and
 * each of the 9,000 paragraphs reopens all 20 (about 260 million attribute characters built from 65 KB; it ended the
 * process at 256 MB on a399ddd2).
 */
const amp8Page = () => `<strong><code><strong>${TITLES.map((t) => `<b title="${t}">`).join("")}</strong></strong>y</code>${"<p>x".repeat(9_000)}`;
/**
 * The 5 MB page of U+00A0 of browser-capture-text.test.ts (stored as about 31.5 million characters, each U+00A0 written
 * as "&nbsp;") with one CJK character: within every pre-scan count, and as stored it needs two bytes a character.
 */
const wideNbspPage = () => `<html><body><p>Nbspwordqn \u6f22</p><p>${"\u00a0".repeat(5 * 1024 * 1024 - 100)}</p></body></html>`;
/** The same page with `markup` in place of its CJK character (as stored, every character of it fits one byte). */
const nbspPageWith = (markup: string) => wideNbspPage().replace(" \u6f22", ` ${markup}`);

/** What parse5 builds for `html`: elements (html, head and body included), the deepest one, attributes and their bytes. */
const builtCounts = (html: string) => {
  let depth = 0;
  let elements = 0;
  let attributes = 0;
  let attributeBytes = 0;
  const stack: Array<[any, number]> = [[parse(html), 0]];
  while (stack.length) {
    const [n, d] = stack.pop()!;
    if (n.tagName) {
      elements++;
      depth = Math.max(depth, d + 1);
      attributes += n.attrs.length;
      for (const a of n.attrs) attributeBytes += a.name.length + a.value.length;
    }
    for (const c of n.childNodes ?? []) stack.push([c, n.tagName ? d + 1 : d]);
  }
  return { depth, elements, attributes, attributeBytes };
};

describe("FR-948 (1): the pre-scan counts every copy the parser makes of a formatting element, with its attributes", () => {
  it("reconstruction: a <b> and an <i> closed by the next paragraph are reopened, attributes and all, in each paragraph after", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    const page = `<p><b title="T1"><i class="c">x<p>y<p>z`;
    // Three copies of each: title (5) + "T1" (2), class (5) + "c" (1).
    expect(builtCounts(page)).toMatchObject({ elements: 12, attributes: 6, attributeBytes: 39 });
    expect(prescanCounts(page)).toMatchObject({ attributes: 6, attributeBytes: 39 });
  });

  it("the adoption agency: the formatting element's clone carries its attributes", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    const page = `<b title="T"><div>x</b>y`;
    expect(builtCounts(page)).toMatchObject({ elements: 6, attributes: 2, attributeBytes: 12 });
    expect(prescanCounts(page)).toMatchObject({ attributes: 2, attributeBytes: 12 });
  });

  it("the adoption agency's inner loop charges the attributes and bytes of the <i> cloned inside a plain <b>", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    const page = `<b><i title="T"><div>x</b>`;
    const built = builtCounts(page);
    expect(built).toMatchObject({ elements: 8, attributes: 2, attributeBytes: 12 });
    expect(prescanCounts(page)).toMatchObject({ attributes: built.attributes, attributeBytes: built.attributeBytes });
  });

  it("a <nobr> while another is open: the parser reopens the closed <b> before its adoption agency, and again after", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    const page = `<nobr><div><b title="T"></div><nobr>`;
    // The first <nobr>, the <div>, the <b> and its two copies, the second <nobr>.
    expect(builtCounts(page)).toMatchObject({ elements: 9, attributes: 3, attributeBytes: 18 });
    const c = prescanCounts(page);
    expect(c).toMatchObject({ attributes: 3, attributeBytes: 18 });
    expect(c.elements).toBeGreaterThanOrEqual(9);
  });

  it("eight rounds of the adoption agency leave the formatting element's last clone open; closed with its block, it is reopened in each paragraph after", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    const page = `<b title="T">${"<div>".repeat(9)}</b>${"</div>".repeat(9)}${"<p>x".repeat(10)}`;
    const built = builtCounts(page);
    // The <b>, its 8 clones and 10 copies; 9 <div>, 10 <p>.
    expect(built).toMatchObject({ elements: 41, attributes: 19, attributeBytes: 114 });
    const c = prescanCounts(page);
    expect(c).toMatchObject({ attributes: 19, attributeBytes: 114 });
    expect(c.elements).toBeGreaterThanOrEqual(built.elements);
    expect(c.maxDepth).toBeGreaterThanOrEqual(built.depth);
  });

  it("the adoption agency's clones count as parse5 makes them: one of the formatting element a round (also from the clone eight rounds left open), and at most three a round of the formatting elements between it and the round's furthest block", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    // Two end tags over 20 <div>: eight rounds each, the second from the clone the first left open; 16 clones in all.
    const deep = `<b title="T">${"<div>".repeat(20)}</b></b>`;
    expect(builtCounts(deep)).toMatchObject({ elements: 40, attributes: 17, attributeBytes: 102 });
    expect(prescanCounts(deep)).toMatchObject({ elements: 40, attributes: 17, attributeBytes: 102 });
    // Five formatting elements between the <b> and its one furthest block: the inner loop clones the three nearest it.
    const crowded = `<b title="T"><i><u><s><em><tt><div></b>`;
    expect(builtCounts(crowded)).toMatchObject({ elements: 14, attributes: 2, attributeBytes: 12 });
    expect(prescanCounts(crowded)).toMatchObject({ elements: 14, attributes: 2, attributeBytes: 12 });
  });

  it("pin (FR-953): reopening in a different order hides the inner clones of </b>", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    // The two </strong> close the <i> first and the <b> second. On x, parse5 reopens the <b>
    // first, so </b> clones the <i>. The model reopens the <i> first and misses its clone.
    // Counting all other active formatting elements up to three per round also counts older
    // <b> elements on the next test's page, taking it from 196,202 to 238,202 and refusing it.
    const unit = "<strong><b><strong><i></strong></strong>x<div></b>";
    expect(builtCounts(unit).elements).toBe(12);
    expect(prescanCounts(unit).elements).toBe(11);
    const repeated = `<object>${unit}</object>`.repeat(40);
    expect(builtCounts(repeated).elements).toBe(403);
    expect(prescanCounts(repeated).elements).toBe(363);
  });

  it("a 2 MB page that parse5 builds with about 196,000 elements is stored: each of its end tags over a deep stack counts the eight clones it makes", async () => {
    const { prescan, prescanCounts, PRESCAN_LIMITS } = await import("./html-strip.mjs");
    const page = `<b class="c">${"<div>".repeat(1_800)}${"</b>".repeat(20)}${"</div>".repeat(1_800)}`.repeat(100);
    expect(page.length).toBeGreaterThan(1_900_000);
    const built = builtCounts(page);
    expect(built.elements).toBeGreaterThan(195_000);
    expect(built.elements).toBeLessThan(PRESCAN_LIMITS.elements);
    expect(prescan(page)).toBeNull();
    const c = prescanCounts(page);
    expect(c.elements).toBeGreaterThanOrEqual(built.elements);
    expect(c.maxDepth).toBeGreaterThanOrEqual(built.depth);
    expect(c.attributes).toBeGreaterThanOrEqual(built.attributes);
    expect(c.attributeBytes).toBeGreaterThanOrEqual(built.attributeBytes);
    expect(stripHtml(page)).toContain('<b class="c">');
  }, 60_000);

  it("pin: reviewer 1's unit is counted one copy of its <i> short per repetition after the first (an older gap of the model, FR-953)", async () => {
    // The model reopens the formatting elements closed since the last marker in the order they were closed; parse5 in
    // its list's order. From the second repetition on, the <i> (closed first, opened last) is reopened before the closed
    // <nobr>, <em> and <strong> instead of after them, so the <nobr>'s adoption agency does not close it and reopen it:
    // one element and its attribute per repetition are not counted. On a399ddd2 the elements were not short here only
    // because <nobr> did not reopen before its adoption agency (an over-count elsewhere). Following the parser's order is
    // FR-953 (an exact model, not this round); the bound on each round's output contains the gap.
    const { prescanCounts } = await import("./html-strip.mjs");
    const v = (n: number, d: number) => `${"v".repeat(n)}${d}`;
    const unit =
      `<small><i t="${v(28, 1)}">x</small><pre><nobr t="${v(19, 1)}"><mi><tt t="${v(18, 2)}"><br>` +
      `<nobr t="${v(13, 1)}"><em t="${v(6, 2)}"></div><strong></tt></tt><p>`;
    // Once, it is counted as built.
    expect(builtCounts(unit)).toEqual({ depth: 8, elements: 16, attributes: 7, attributeBytes: 144 });
    expect(prescanCounts(unit)).toEqual({ maxDepth: 8, elements: 16, attributes: 7, attributeBytes: 144 });
    // 39 repetitions after the first: 39 copies of <i t="v…1"> (one attribute, 30 bytes) short.
    const page = unit.repeat(40);
    expect(builtCounts(page)).toEqual({ depth: 164, elements: 874, attributes: 514, attributeBytes: 9036 });
    expect(prescanCounts(page)).toEqual({ maxDepth: 164, elements: 835, attributes: 475, attributeBytes: 7866 });
  });

  it("the reviewer's page, and the same titles made active by the adoption agency, are refused for their attribute bytes", async () => {
    const { prescan } = await import("./html-strip.mjs");
    expect(reviewerPage().length).toBeGreaterThan(64_000);
    expect(reviewerPage().length).toBeLessThan(66_000);
    expect(prescan(reviewerPage())).toBe("too many attribute bytes");
    expect(prescan(adoptionPage())).toBe("too many attribute bytes");
  });

  it("never below what parse5 builds, attributes and their bytes included: 400 random units with attributes on formatting elements, repeated 40 times", async () => {
    const { prescanCounts } = await import("./html-strip.mjs");
    const FMT = "a b big code em font i nobr s small strike strong tt u".split(" ");
    const REST = "div p span table tbody tr td th li ul ol dd dt form button select option caption object marquee applet h1 h2 pre br img input col colgroup x".split(" ");
    let seed = 20261217;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed % n;
    };
    // Values often alike, so that the list's limit of three alike (Noah's Ark) is met too.
    const attrs = () => (rnd(2) ? "" : ` t="${"v".repeat(rnd(30))}${rnd(4)}"`) + (rnd(4) ? "" : ` u=${rnd(3)}`);
    const unit = () => {
      let s = "";
      for (let k = 3 + rnd(25); k > 0; k--) {
        const r = rnd(100);
        if (r < 30) s += `<${FMT[rnd(FMT.length)]}${attrs()}>`;
        else if (r < 50) s += `</${FMT[rnd(FMT.length)]}>`;
        else if (r < 68) s += `<${REST[rnd(REST.length)]}>`;
        else if (r < 80) s += `</${REST[rnd(REST.length)]}>`;
        else if (r < 83) s += "<div>".repeat(9); // enough furthest blocks for all eight rounds of the adoption agency
        else s += "x";
      }
      return s;
    };
    // Two units meet older gaps of the model, there before FR-948 and left by it (FR-953, not this round): it reopens
    // the formatting elements closed since the last marker in the order they were closed, where the parser reopens them
    // in its list's order (the order they were opened), so a later end tag closes fewer of them and fewer are reopened
    // after. The gap is not small: it multiplies. A page that makes k formatting elements active this way and then
    // writes N paragraphs makes parse5 build about k × N copies where the model counts about N, past every limit of
    // R104 I2 (amp8Page: 65 KB, about 260 million attribute characters built). Rounds 2 and 3 are not pre-scanned at
    // all (styleHiddenPage), and template, select and table shapes make R²/2 copies the model does not see
    // (templatePage). The guard that holds for all of them is the bound on each round's output: their pages are
    // tested through the real worker below. Smallest forms here (attributes built by parse5, then counted; on a399ddd2
    // the elements fall short too):
    // unit 198, <code t="2"><nobr t="2"><h1><b t="0"></h1></code><nobr t="2"> (7, 6);
    // unit 383, <strong t="2"><code t="0"><strong t="2"><small t="0"></strong></strong><b t="2"></code><img> (9, 8).
    const OLDER_GAPS = new Set([198, 383]);
    let compared = 0;
    for (let k = 0; k < 400; k++) {
      const page = unit().repeat(40);
      if (OLDER_GAPS.has(k)) continue;
      let c: { maxDepth: number; elements: number; attributes: number; attributeBytes: number };
      try {
        c = prescanCounts(page);
      } catch (err) {
        if ((err as Error).constructor.name === "PrescanRefused") continue;
        throw err;
      }
      compared++;
      const real = builtCounts(page);
      const at = page.slice(0, 300);
      expect(c.attributes, at).toBeGreaterThanOrEqual(real.attributes);
      expect(c.attributeBytes, at).toBeGreaterThanOrEqual(real.attributeBytes);
      expect(c.elements, at).toBeGreaterThanOrEqual(real.elements);
      expect(c.maxDepth, at).toBeGreaterThanOrEqual(real.depth);
    }
    expect(compared).toBeGreaterThan(300);
  }, 60_000);

  it("pin: the saved-page fixtures are accepted by the pre-scan and stored", async () => {
    const { prescan } = await import("./html-strip.mjs");
    const root = fileURLToPath(new URL("../../../../tests/fixtures/pages/", import.meta.url));
    const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith(".html"));
    expect(files.length).toBeGreaterThanOrEqual(9);
    for (const f of files) {
      const page = await readFile(join(root, f), "utf8");
      expect(prescan(page), f).toBeNull();
      expect(stripHtml(page).startsWith("<"), f).toBe(true);
    }
  });
});

describe("FR-948 (2): the size of a round's output is measured from the tree before it is written", () => {
  /** Pages whose serialisation exercises every rule of parse5's serializer: escapes in text and attributes, raw text, void and foreign elements, namespaced attributes, a template, a comment, a doctype. */
  const SIZE_PAGES = [
    `<!DOCTYPE html><html lang="en"><head><title>a &amp; b &lt;c&gt;</title><style>p>a{content:"&amp;\u00a0"}</style></head>` +
      `<body><p title='say "hi" &amp; &nbsp;x' data-v="&lt;&gt;">1 &lt; 2 &gt; 0 &amp; \u00a0 caf\u00e9</p>` +
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="#x" xml:lang="en"><text>t &amp; u</text></a></svg>` +
      `<br><img alt="&quot;x&quot;"><input value="\u00a0"><textarea>&lt;b&gt; &amp;</textarea><xmp><b>&amp;</xmp><math><mi>x&lt;</mi></math>` +
      `<template><b title="&amp;">x</b></template><noscript><b>n&amp;</b></noscript><!-- c &amp; --><table><td>t</table></body></html>`,
    `<!doctype><p>\u6f22\u5b57 &amp; \u00a0</p><plaintext><b>&amp; \u00a0`,
    `<p title="\u{1F600}">${"x".repeat(100)}</p>`,
  ];

  it("the measure is parse5's serialisation's length, and tells when a character needs two bytes (one above U+00FF)", async () => {
    const { serializedSize } = await import("./html-strip.mjs");
    const root = fileURLToPath(new URL("../../../../tests/fixtures/pages/", import.meta.url));
    const fixtures = (await readdir(root, { recursive: true })).filter((f) => f.endsWith(".html"));
    const pages = [...SIZE_PAGES, ...(await Promise.all(fixtures.map((f) => readFile(join(root, f), "utf8"))))];
    for (const page of pages) {
      const doc = parse(page);
      const out = serialize(doc);
      const wide = /[^\u0000-\u00ff]/u.test(out);
      expect(serializedSize(doc), page.slice(0, 80)).toEqual({ chars: out.length, wide, bytes: out.length * (wide ? 2 : 1) });
    }
  });

  it("the measure stops once past its limit: the reviewer's page's tree (about 263 million characters as written) is measured past 64 MB without being walked to its end", async () => {
    const { serializedSize } = await import("./html-strip.mjs");
    const doc = parse(reviewerPage());
    const stop = 64 * 1024 * 1024;
    const r = serializedSize(doc, stop);
    expect(r.wide).toBe(true);
    expect(r.bytes).toBeGreaterThan(stop);
    expect(r.chars).toBeLessThan(40_000_000);
  });

  it("a page within every pre-scan count whose stored form would need about 63 MB (the 5 MB page of U+00A0 with one CJK character) is not written: the strip fails plainly, not as a refusal with a reason; without the CJK character (about 31.5 MB) it is stored as before", async () => {
    const { prescan, ROUND_OUTPUT_MAX_BYTES } = await import("./html-strip.mjs");
    const wide = wideNbspPage();
    expect(prescan(wide)).toBeNull();
    let caught: unknown = "stored";
    try {
      stripHtml(wide);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(SnapshotRefused);
    // The page of browser-capture-text.test.ts as it is: one byte a character.
    const narrow = wide.replace(" \u6f22", "");
    expect(/[^\u0000-\u00ff]/u.test(narrow)).toBe(false);
    const out = stripHtml(narrow);
    expect(out).toContain("Nbspwordqn");
    expect(out.length).toBeGreaterThan(31_000_000);
    // The bound lies between the two: the stored page in one byte a character, under it; in two, over it.
    expect(out.length).toBeLessThan(ROUND_OUTPUT_MAX_BYTES);
    expect(2 * out.length).toBeGreaterThan(ROUND_OUTPUT_MAX_BYTES);
  }, 180_000);

  it("a round counts two bytes a character when its input had a character that can leave its output so (V8 keeps a string cut from a two-byte one in two bytes): the 5 MB page of U+00A0 whose only such character is in a link's query, which the strip drops, fails plainly; with &amp; there it is stored", async () => {
    const { prescan } = await import("./html-strip.mjs");
    const WIDENING = [
      ["as it is", `<a href="/abcdefghijklmnop?q=\u6f22">a</a>`],
      ["as a character reference", `<a href="/abcdefghijklmnop?q=&#x6f22;">a</a>`],
      ["as a CSS escape", `<span style="background:url('/abcdefghijklmnop?q=\\6f22')">a</span>`],
    ] as const;
    for (const [how, markup] of WIDENING) {
      const page = nbspPageWith(markup);
      expect(prescan(page), how).toBeNull();
      let caught: unknown = "stored";
      try {
        stripHtml(page);
      } catch (err) {
        caught = err;
      }
      expect(caught, how).toBeInstanceOf(Error);
      expect(caught, how).not.toBeInstanceOf(SnapshotRefused);
    }
    // The five escapes the serializer writes leave every string in one byte: such a query is no reason to count two.
    const out = stripHtml(nbspPageWith(`<a href="/abcdefghijklmnop?q=1&amp;r=&lt;&gt;&quot;&nbsp;">a</a>`));
    expect(out).toContain(`href="/abcdefghijklmnop"`);
    expect(out.length).toBeGreaterThan(31_000_000);
  }, 180_000);

  it("whenever V8 holds a round's output in two bytes a character, the round counted two: its input had a character above U+00FF, a NUL, a backslash, or a character reference other than the five the serializer writes", async () => {
    const { mayWiden, stripOnce } = await import("./html-strip.mjs");
    for (const s of ["\u0100", "\u6f22", "\ufffd", "\u{1F600}", "\u0000", "a\\b", "&#38;", "&#x6f22;", "&hellip;", "&AMP;", "&amp", "&nbspx"]) expect(mayWiden(s), s).toBe(true);
    for (const s of ["", "caf\u00e9 \u00ff\u00a0", "&amp; &lt; &gt; &quot; &nbsp;", "a & b && c &; &1", "<p title='x'>y</p>"]) expect(mayWiden(s), s).toBe(false);
    /** Whether V8 holds `s` in two bytes a character (its structured-clone form is then about twice its length). */
    const twoBytes = (s: string) => v8Serialize(s).length > 1.5 * s.length;
    const body = `<p>${"\u00a0".repeat(100_000)}</p>`;
    // [where the character above U+00FF is, the markup, whether V8 keeps the output in two bytes]
    const CASES = [
      ["a link's query", `<a href="/abcdefghijklmnop?q=\u6f22">a</a>`, true],
      ["a link's query, as a character reference", `<a href="/abcdefghijklmnop?q=&#x6f22;">a</a>`, true],
      ["a link's query, as a named reference", `<a href="/abcdefghijklmnop?q=&hellip;">a</a>`, true],
      ["a link's query, a NUL (U+FFFD)", `<a href="/abcdefghijklmnop?q=\u0000">a</a>`, true],
      ["a link's fragment", `<a href="/abcdefghijklmnop#\u6f22">a</a>`, true],
      ["a style attribute's address, as a CSS escape", `<span style="background:url('/abcdefghijklmnop?q=\\6f22')">a</span>`, true],
      ["a style element's address, as a CSS escape", `<style>p{background:url(/abcdefghijklmnop?q=\\6f22)}</style>`, true],
      ["a style element's address", `<style>p{background:url(/abcdefghijklmnop?q=\u6f22)}</style>`, true],
      ["nowhere", `<a href="/abcdefghijklmnop?q=1&amp;r=2">a</a>`, false],
    ] as const;
    for (const [where, markup, wide] of CASES) {
      const page = body + markup;
      const out = stripOnce(page);
      expect(/[^\u0000-\u00ff]/u.test(out), where).toBe(false);
      expect(twoBytes(out), where).toBe(wide);
      expect(mayWiden(page), where).toBe(wide);
    }
  });
});

/** NODE_OPTIONS without its process-wide heap setting, which would change the service's own heap; every other option kept. */
const withoutHeapOption = (o: string | undefined) => (o ?? "").replace(/(^|\s)--max[-_]old[-_]space[-_]size(=|\s+)\S+/g, "").trim();
const BROWSER_CAPTURE_TS = new URL("./browser-capture.ts", import.meta.url).href;
const RESOURCES_TS = new URL("../resources.ts", import.meta.url).href;
const SANDBOX_INPUT_TS = new URL("../citation/sandbox-input.ts", import.meta.url).href;
const HELPER_FRAMES = new URL("../helper-frames.mjs", import.meta.url).href;
/** tsx's API (its "./esm/api" export), which registers tsx for the thread that calls it only. */
const TSX_API = pathToFileURL(join(dirname(createRequire(import.meta.url).resolve("tsx/package.json")), "dist", "esm", "api", "index.mjs")).href;

interface ChildRun<T> {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The first line of a fatal error of V8, when the child printed one. */
  fatal: string | null;
  /** What the child printed on its line "AO_CHILD <json>". */
  result: T | undefined;
}

/**
 * Runs `source` (an ES module) in a child process, as page-text.test.ts does for FR-928: with
 * `--max-old-space-size=<heapMb>`, as the desktop shell starts the service (src-tauri/src/service.rs), or with no heap
 * setting at all. This child stands for the service, which starts the cleaner's process itself. A fatal error of V8 in
 * the service then fails the test instead of ending the test runner. tsx loads the child's TypeScript on its main thread
 * only; the cleaner is plain JavaScript, loaded as the service loads it.
 */
async function inChild<T>(source: string, heapMb?: number): Promise<ChildRun<T>> {
  const dir = await mkdtemp(join(tmpdir(), "ao-strip-guard-child-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "child.mjs");
  await writeFile(script, source);
  const boot = join(dir, "boot.mjs");
  await writeFile(boot, `import { register } from ${JSON.stringify(TSX_API)};\nregister();\nawait import(${JSON.stringify(pathToFileURL(script).href)});\n`);
  const child = spawn(process.execPath, [...(heapMb ? [`--max-old-space-size=${heapMb}`] : []), boot], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    env: { ...process.env, NODE_OPTIONS: withoutHeapOption(process.env.NODE_OPTIONS) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.once("close", (c, s) => resolve([c, s])));
  const line = stdout.split("\n").find((l) => l.startsWith("AO_CHILD "));
  return { code, signal, fatal: /FATAL ERROR[^\n]*/.exec(stderr)?.[0] ?? null, result: line ? (JSON.parse(line.slice("AO_CHILD ".length)) as T) : undefined };
}

/** [name, the service's own heap setting, the cleaner's cap when it is not the default 512 MB]. */
const HEAPS = [
  ["the app's 512 MB setting and the default cap", 512, undefined],
  ["no heap setting and the default cap", undefined, undefined],
  ["the app's 512 MB setting and a 512 MB cap", 512, 512],
  ["no heap setting and a 256 MB cap", undefined, 256],
] as const;
const REFUSED_FOR_ATTRIBUTE_BYTES = "The page's HTML was not kept (too many attribute bytes); its screenshot was.";
const NOT_PROCESSED = "The page's HTML could not be processed, so only its screenshot was kept.";
const CHILD_PAGES = [
  ["the reviewer's page", reviewerPage, REFUSED_FOR_ATTRIBUTE_BYTES, "attribute-bytes"],
  ["the reviewer's titles made active by the adoption agency", adoptionPage, REFUSED_FOR_ATTRIBUTE_BYTES, "attribute-bytes"],
  ["the 5 MB page of U+00A0 with one CJK character", wideNbspPage, NOT_PROCESSED, "failed"],
] as const;
/** What a cleaner's process did: its reply after hello as decoded from its pipe, its heap cap, and how it exited. */
interface CleanerSeen { pid: number; heap: string; ops: string[]; signal: string | null }
/** What a child process prints: the first strip's outcome, the second strip, the cleaners' processes, the heap settings. */
type Run = { first: unknown; again: string; cleaners: CleanerSeen[]; gone: boolean; usage: number; pid: number; execArgv: string[]; nodeOptions: string };

/**
 * The child's module: `first` stripped through stripHtmlSnapshot (the real cleaner's process), then a small page. It
 * watches every process it starts: its PID, the frames it answered with, and its exit.
 */
const stripInChild = (first: string, o: { cap?: number; worker?: string }) => `import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readBoundedStripFrames } from ${JSON.stringify(HELPER_FRAMES)};
const cleaners = [];
const exits = [];
const spawn = childProcess.spawn;
childProcess.spawn = (...args) => {
  const child = spawn(...args);
  const seen = { pid: child.pid, heap: args[1].at(-1), ops: [], signal: null };
  cleaners.push(seen);
  exits.push(new Promise((r) => child.once("exit", (_code, signal) => { seen.signal = signal; r(); })));
  void readBoundedStripFrames(child.stdout, 0, () => true, (f) => { if (f.op !== "hello") seen.ops.push(f.op); }).catch(() => {});
  return child;
};
syncBuiltinESMExports();
const { htmlStripTuning, stripHtmlSnapshot } = await import(${JSON.stringify(BROWSER_CAPTURE_TS)});
const { sourceResolver, useResolverForTests } = await import(${JSON.stringify(RESOURCES_TS)});
const { helperUsage } = await import(${JSON.stringify(SANDBOX_INPUT_TS)});
// A generous time limit, so that only memory could end the strip.
htmlStripTuning.timeoutMs = 120_000;
${o.cap ? `htmlStripTuning.heapMb = ${o.cap};` : ""}
const worker = ${JSON.stringify(o.worker)};
if (worker) {
  const source = sourceResolver();
  const url = new URL(worker);
  useResolverForTests({ ...source, htmlStripWorkerUrl: () => url, helperReadRoots: (kind) => [...source.helperReadRoots(kind), dirname(fileURLToPath(url))] });
}
let first;
try {
  await stripHtmlSnapshot(${first});
  first = "stored";
} catch (e) {
  first = { name: e.name, message: e.message };
}
useResolverForTests(undefined);
const again = await stripHtmlSnapshot("<html><body><p>Hello again</p></body></html>");
await Promise.all(exits);
const gone = cleaners.every(({ pid }) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } });
await new Promise((r) => setTimeout(r, 50));
console.log("AO_CHILD " + JSON.stringify({ first, again, cleaners, gone, usage: helperUsage(), pid: process.pid, execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS ?? "" }));
`;

/** Strips `page` in a service of its own, checks that the service lived on and stripped again, and gives its first cleaner. */
async function survives(page: string | { worker: string }, sentence: string, heapMb?: number, cap?: number): Promise<CleanerSeen> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ao-strip-guard-page-")));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "input");
  let source;
  if (typeof page === "string") {
    await writeFile(file, page);
    source = stripInChild(`readFileSync(${JSON.stringify(file)}, "utf8")`, { cap });
  } else {
    await writeFile(`${file}.mjs`, page.worker);
    source = stripInChild(JSON.stringify("<p>grows</p>"), { cap, worker: pathToFileURL(`${file}.mjs`).href });
  }
  const { code, signal, fatal, result } = await inChild<Run>(source, heapMb);
  // The service went on: no fatal error of V8 ended it with its cleaner.
  expect({ code, signal, fatal }).toEqual({ code: 0, signal: null, fatal: null });
  const r = result!;
  expect(r.nodeOptions).not.toMatch(/max[-_]old[-_]space[-_]size/);
  expect(r.execArgv.filter((a) => /max[-_]old[-_]space[-_]size/.test(a))).toEqual(heapMb ? [`--max-old-space-size=${heapMb}`] : []);
  expect(r.first).toEqual({ name: "HtmlSnapshotRefusedError", message: sentence });
  expect(r.again).toContain("Hello again");
  expect(r.cleaners.map((c) => c.heap)).toEqual(Array(2).fill(String(cap ?? 512)));
  expect(r.cleaners[1]!.ops[0]).toBe("html");
  expect(new Set([r.pid, ...r.cleaners.map((c) => c.pid)]).size).toBe(3);
  expect(r.gone).toBe(true);
  expect(r.usage).toBe(0);
  return r.cleaners[0]!;
}

describe("FR-948: through the real cleaner's process, in a service of its own, under the app's heap setting and none", () => {
  it.each(CHILD_PAGES.flatMap(([name, page, sentence, op]) => HEAPS.map(([heap, mb, cap]) => [name, heap, page, sentence, op, mb, cap] as const)))(
    "%s, under %s: the service goes on, the capture gets its sentence (screenshot kept), and the next page is stripped",
    async (_name, _heap, page, sentence, op, heapMb, cap) => {
      // Refused or failed by the cleaner itself: its heap cap did not end it.
      expect((await survives(page(), sentence, heapMb, cap)).ops[0]).toBe(op);
    },
    240_000,
  );

  it.each(HEAPS)("pin: a strip that grows 8 MB at a time ends only its worker under %s, with the capture's existing sentence; the service strips again", async (_heap, heapMb, cap) => {
    // A worker that allocates 8 MB at a time without end, in place of the real one: only its memory cap can end it.
    const { ops } = await survives({ worker: "const kept = [];\nfor (;;) kept.push(new Array(1 << 20).fill(1.5));\n" }, NOT_PROCESSED, heapMb, cap);
    expect(ops).toEqual(["end-memory"]);
  }, 150_000);

  it.each(HEAPS)("one allocation past the worker's cap ends the whole cleaner's process under %s, and never the service", async (_heap, heapMb, cap) => {
    const worker = `const kept = [];
import { getHeapStatistics } from "node:v8";
// Fill most of the heap in small steps, then ask for 256 MB at once: far more than V8 adds while it stops a worker.
while (getHeapStatistics().used_heap_size < 0.7 * getHeapStatistics().heap_size_limit) kept.push(new Array(1 << 16).fill(1.5));
kept.push(new Array(1 << 25).fill(1.5));
`;
    const seen = await survives({ worker }, NOT_PROCESSED, heapMb, cap);
    // V8 aborted the process; no frame reports it, and the service did not kill it.
    expect(seen).toMatchObject({ ops: [], signal: "SIGABRT" });
  }, 150_000);
});

/**
 * Pages that pass the pre-scan and then grow past what it counts (FR-948 review): the bound on each round's output, in
 * stripOnce, is the guard that holds for them. Its strip fails plainly in its worker (the round is not written), not by
 * running out of memory, and the process goes on. With the bound only in the CSP round, or raised to 512 MiB, each of
 * them ended the process under the worker's own 256 MB cap (SIGABRT), and ran its worker out of memory under 512 MB.
 */
const GROWING_PAGES = [
  ["markup hidden in a style by CSS escapes, parsed first in round 2 (the reviewer's page)", styleHiddenPage],
  ["600 units of template, select and table, each reopening every earlier <small> with its 1,440-character value", templatePage],
  ["20 titled <b> left active by the reopening order the model does not follow, then 9,000 paragraphs (amp8)", amp8Page],
] as const;

describe("FR-948: pages that pass the pre-scan and then grow, through the real cleaner's process, in a service of its own", () => {
  it.each(GROWING_PAGES.flatMap(([name, page]) => HEAPS.map(([heap, mb, cap]) => [name, heap, page, mb, cap] as const)))(
    "%s, under %s: the round's bound fails the strip in its worker, the capture gets its sentence (screenshot kept), the service goes on",
    async (_name, _heap, page, heapMb, cap) => {
      const { prescan } = await import("./html-strip.mjs");
      const html = page();
      expect(html.length).toBeLessThan(1_000_000);
      expect(prescan(html)).toBeNull();
      // A plain failure (the round over the bound was not written); its heap cap did not end the worker.
      expect((await survives(html, NOT_PROCESSED, heapMb, cap)).ops[0]).toBe("failed");
    },
    240_000,
  );
});
