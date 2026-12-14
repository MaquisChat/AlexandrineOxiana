import assert from "node:assert/strict";
import { get, type IncomingMessage } from "node:http";
import { test } from "node:test";
import {
  PASTED_AUTHOR,
  PASTED_PUBLICATION_DATE,
  PASTED_RARE_WORD,
  PASTED_TITLE,
  startPastedSite,
} from "./pasted-site.js";

test("serves a synthetic article and counts its lazy image request", async (t) => {
  const site = await startPastedSite();
  t.after(() => site.close());
  assert.equal(new URL(site.article).origin, `http://127.0.0.1:${site.port}`);

  const article = await fetch(site.article);
  assert.equal(article.status, 200);
  assert.match(article.headers.get("content-type") ?? "", /^text\/html\b/);
  const html = await article.text();
  assert.ok(html.includes(`<meta name="citation_title" content="${PASTED_TITLE}">`));
  assert.ok(html.includes(`<meta name="citation_author" content="${PASTED_AUTHOR}">`));
  assert.ok(html.includes(`<meta name="citation_publication_date" content="${PASTED_PUBLICATION_DATE}">`));
  assert.ok(html.includes(`<h1>${PASTED_TITLE}</h1>`));
  assert.match(html.split("<body>")[1] ?? "", new RegExp(`\\b${PASTED_RARE_WORD}\\b`));
  assert.match(html, /<img\b[^>]* loading="lazy"[^>]* src="\/lazy\.svg"/);

  assert.equal(site.lazyRequests(), 0);
  const image = await fetch(new URL("/lazy.svg", site.article));
  assert.equal(image.status, 200);
  assert.match(image.headers.get("content-type") ?? "", /^image\/svg\+xml\b/);
  assert.match(await image.text(), /<svg\b/);
  assert.equal(site.lazyRequests(), 1);
  assert.equal(site.privateRequests(), 0);
});

test("uses one separate loopback listener for both private references", async (t) => {
  const site = await startPastedSite();
  t.after(() => site.close());
  const html = await (await fetch(site.article)).text();
  const image = /<img\b[^>]* src="(http:\/\/127\.0\.0\.1:\d+\/private-image\.svg)"/.exec(html)?.[1];
  const request = /fetch\("(http:\/\/127\.0\.0\.1:\d+\/private-fetch)"\)/.exec(html)?.[1];
  assert.ok(image && request);
  assert.notEqual(new URL(image).origin, new URL(site.article).origin);
  assert.equal(new URL(image).origin, new URL(request).origin);
  assert.equal(site.privateRequests(), 0);

  const privateImage = await fetch(image);
  assert.equal(privateImage.status, 200);
  await privateImage.text();
  assert.equal((await fetch(request)).status, 204);
  assert.equal(site.privateRequests(), 2);

  const unknownPath = await fetch(new URL("/article.html", site.article));
  assert.equal(unknownPath.status, 404);
  await unknownPath.text();
  const misplacedAsset = await fetch(new URL("/lazy.svg", image));
  assert.equal(misplacedAsset.status, 404);
  await misplacedAsset.text();
  assert.equal((await fetch(site.article, { method: "POST" })).status, 405);
});

test("leaves the slow response pending and closes both listeners", async (t) => {
  const site = await startPastedSite();
  t.after(() => site.close());
  const html = await (await fetch(site.article)).text();
  const privateOrigin = /http:\/\/127\.0\.0\.1:\d+\/private-fetch/.exec(html)?.[0];
  assert.ok(privateOrigin);
  assert.equal(new URL(site.slow).origin, new URL(site.article).origin);
  assert.equal(site.slowRequests(), 0);

  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(site.slow, resolve).once("error", reject);
  });
  response.resume();
  const disconnected = new Promise<void>((resolve) => response.once("close", resolve));
  assert.equal(site.slowRequests(), 1);
  assert.equal(response.complete, false);
  await Promise.all([site.close(), site.close(), disconnected]);
  assert.equal(response.complete, false);
  await assert.rejects(fetch(site.article));
  await assert.rejects(fetch(privateOrigin));
});

test("serves a short consent gate as an origin 403", async (t) => {
  const site = await startPastedSite();
  t.after(() => site.close());
  assert.equal(new URL(site.consent).origin, new URL(site.article).origin);
  const consent = await fetch(site.consent, { redirect: "error" });
  assert.equal(consent.status, 403);
  assert.match(consent.headers.get("content-type") ?? "", /^text\/html\b/);
  const html = await consent.text();
  assert.doesNotMatch(html, /<script\b|(?:src|href)\s*=/i);
  const body = /<body>([\s\S]*)<\/body>/.exec(html)?.[1];
  assert.ok(body);
  const visible = body.replace(/<[^>]+>/g, "").trim();
  assert.match(visible, /consent/i);
  assert.ok(visible.length < 200);
  assert.equal(site.privateRequests(), 0);
});
