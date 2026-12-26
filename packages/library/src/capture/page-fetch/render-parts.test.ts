import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { stripHtml } from "../html-strip.mjs";
import { lines, noBrowser, realBrowser } from "./render-fixture.js";

// FR-1079 (2): text inside page components and frames.
describe.skipIf(noBrowser)("the text of components and frames in the kept HTML", () => {
  const { see } = realBrowser();
  const component = (inner: string, light = "", tag = "x-part") => `<${tag}><template shadowrootmode="open">${inner}</template>${light}</${tag}>`;

  it("holds a component's text with its slots in the right places", async () => {
    const { html } = await see(`<main>${lines(8)}</main>` + component(
      `<div>before <slot name="name">nobody</slot> between <slot></slot> after <slot name="empty">wombat</slot></div>` + component("<p>numbat</p>", "", "x-inner"),
      `<b slot="name">quokka</b><i>bilby</i><u slot="nowhere">bandicoot</u>`));
    const words = html!.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(words).toContain("before quokka between bilby after wombat numbat");
    // What the page shows nowhere stays, as today, but hidden.
    expect(html).toMatch(/hidden=""[^>]*><u slot="nowhere">bandicoot/);
    expect(html!.split("quokka")).toHaveLength(2);
    expect(html).not.toContain("shadowroot");
  });

  it("gives a page built wholly of components its text, and no note", async () => {
    const result = await see(component(component(`<h1>Marsh</h1><slot></slot>`, lines(12), "x-article")));
    expect(result.html).toContain("line-12 ");
    expect(result.notes).toEqual([]);
  });

  it("holds frames of the same site, also a page made of frames, and none of another site", async () => {
    const other = createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end("<p>numbat</p>"); });
    other.listen(0, "127.0.0.1");
    await once(other, "listening");
    try {
      const answer = (req: { url?: string }, res: import("node:http").ServerResponse) => {
        res.setHeader("content-type", "text/html");
        res.end(`<!doctype html><title>inner title</title><meta property="og:title" content="inner meta"><style>p{color:red}</style>
          <p>quokka ${req.url}</p><a href="next.html">on</a>${lines(6)}<iframe srcdoc="<p>deep wombat</p>"></iframe>`);
      };
      const page = await see(`<main>${lines(8)}</main><iframe src="/in/a.html"></iframe><iframe src="/hidden" style="display:none"></iframe>
        <iframe src="http://127.0.0.1:${(other.address() as AddressInfo).port}/"></iframe>`, { answer });
      expect(page.html).toContain("quokka /in/a.html");
      expect(page.html).toContain("deep wombat");
      expect(page.html).toMatch(/href="http:\/\/127\.0\.0\.1:\d+\/in\/next\.html"/);
      for (const word of ["numbat", "/hidden<", "inner title", "inner meta", "color:red"]) expect(page.html, word).not.toContain(word);

      const set = await see(`<!doctype html><title>Set</title><frameset cols="50%,50%"><frame src="/one"><frame src="/two"></frameset>`, { answer });
      expect(stripHtml(set.html!)).toMatch(/quokka \/one[^]*quokka \/two/);
      expect(set.notes).toEqual([]);
    } finally {
      other.close();
      other.closeAllConnections();
    }
  });

  it("does not let a component's styles reach the page, and hides what they hid", async () => {
    const { html } = await see(`<style>p{color:rgb(1,2,3)}</style>${lines(8)}` + component(
      `<style>p{color:red}.off{display:none}</style><link rel="stylesheet" href="data:text/css,p{color:lime}"><p>quokka</p><p class="off">wombat</p>`));
    expect(html).toContain("color:rgb(1,2,3)");
    for (const gone of ["color:red", "color:lime", ".off{"]) expect(html).not.toContain(gone);
    expect(html).toMatch(/<p>quokka/);
    expect(html).toMatch(/<p class="off" hidden="">wombat/);
  });

  it("brings nothing back that the cleaning takes out", async () => {
    const bad = `<script>window.SECRETX1</script><img src="x.png?token=SECRETX2" onerror="SECRETX3"><a href="javascript:SECRETX4">a</a>
      <form><input type="password" value="SECRETX5"><input type="hidden" name="t" value="SECRETX6"><input name="childNodes"></form>
      <template><p>SECRETX7</p></template><object data="/SECRETX8"></object><p>quokka</p>`;
    const { html } = await see(lines(8) + component(bad) + `<iframe srcdoc="${bad.replaceAll('"', "&quot;")}"></iframe>`);
    const kept = stripHtml(html!);
    expect(kept.split("quokka")).toHaveLength(3);
    expect(kept).not.toContain("SECRETX");
    expect(kept).not.toMatch(/<script|<iframe|<template|<object|onerror|javascript:|type="password"/i);
  });
});
