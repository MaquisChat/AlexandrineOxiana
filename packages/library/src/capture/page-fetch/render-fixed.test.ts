import { describe, expect, it } from "vitest";
import { lines, noBrowser, pagesWith, pdfPages, realBrowser } from "./render-fixture.js";

// FR-1078: a browser prints an element that is fixed to the window on every page, over the text.
describe.skipIf(noBrowser)("what a page fixes to the window", () => {
  const { see } = realBrowser();

  it.each([
    ["a bar at the top", 20, `<div style="position:fixed;top:0;left:0;right:0;height:80px;background:#fc0;z-index:9">quokka</div>`],
    ["a banner at the bottom", 590, `<div style="position:fixed;bottom:0;left:0;right:0;height:230px;background:#fc0;transition:all .3s">quokka</div>`],
    ["a list at the side", 20, `<nav style="position:fixed!important;top:0;right:0;width:160px;height:100vh;background:#fc0">quokka</nav>`],
    ["a dialog in the middle of a dimmed window", 400,
      `<div style="position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center"><div style="background:#fff;width:500px">quokka</div></div>`],
    ["a dialog centred by a shift of its own", 400,
      `<div role="dialog" style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#fff;width:500px">quokka</div>`],
    ["a bar inside a component", 20,
      `<x-bar><template shadowrootmode="open"><style>div{position:fixed;top:0;left:0;right:0;height:80px;background:#fc0}</style><div>quokka</div></template></x-bar>`],
    ["a bar that the page draws from its style sheet", 20,
      `<style>main::after{content:"quokka";position:fixed;top:0;left:0;right:0;height:80px;background:#fc0}</style>`],
    ["a banner in a foot of the page with its own position", 700,
      `<footer style="position:relative;overflow:hidden"><style>footer .note{color:#123;font-size:20px}</style><div class="note" style="position:fixed;bottom:0;left:0;right:0;height:120px;background:#fc0">quokka</div></footer>`],
  ])("prints %s once, where the picture shows it", async (_, top, markup) => {
    const result = await see(`<body style="font:16px/20px sans-serif"><main>${lines(90)}</main>${markup}`);
    const pages = await pdfPages(result.pdf);
    expect(pages.length).toBeGreaterThan(3);
    expect(pagesWith(pages, "quokka")).toEqual([1]);
    const at = pages[0]!.items.find((item) => item.text.includes("quokka"))!.top;
    expect(Math.abs(at - top)).toBeLessThan(40);
    for (let n = 1; n <= 90; n++) expect(pagesWith(pages, `line-${n} `), `line-${n}`).toHaveLength(1);
    // The kept HTML is the page's own, not the one made for printing.
    expect(result.html).not.toContain("absolute");
  });

  it("prints the browser's own dialog and its dimmed background on the first page only", async () => {
    const print = async (background: string) => await pdfPages((await see(`<main>${lines(90)}</main>
      <style>dialog::backdrop{background:${background}}</style><dialog>quokka</dialog><script>document.querySelector("dialog").showModal()</script>`)).pdf);
    const [dim, clear] = [await print("rgba(0,0,0,.4)"), await print("none")];
    expect(pagesWith(dim, "quokka")).toEqual([1]);
    expect(dim[0]!.drawn).toBeGreaterThan(clear[0]!.drawn);
    expect(dim.slice(1).map((page) => page.drawn)).toEqual(clear.slice(1).map((page) => page.drawn));
  });

  it("keeps what stands outside the window out of the print, and the size of the letters", async () => {
    const plain = await pdfPages((await see(`<main>${lines(60)}</main>`)).pdf);
    const pages = await pdfPages((await see(`<main>${lines(60)}</main>
      <aside style="position:fixed;top:0;right:-400px;width:400px;height:100%">quokka</aside>
      <aside style="position:fixed;top:0;left:100%;width:900px">wombat</aside>
      <aside style="position:fixed;bottom:0;left:0;right:0;transform:translateY(110%)">numbat</aside>`)).pdf);
    expect(pages.map((page) => page.text)).toEqual(plain.map((page) => page.text));
    expect(pages[0]!.items[0]!.size).toBeCloseTo(plain[0]!.items[0]!.size, 3);
  });

  it("leaves an element fixed to a part of the page, and sticky heads, at their places", async () => {
    const page = `<section><h2 style="position:sticky;top:0;background:#fc0">head-one</h2>${lines(40)}</section>
      <section><h2 style="position:sticky;top:0;background:#fc0">head-two</h2>${lines(40)}</section>
      <div style="transform:translateX(0);height:90px"><div style="position:fixed;top:0">quokka</div></div>`;
    const pages = await pdfPages((await see(page)).pdf);
    expect(pagesWith(pages, "head-one")).toEqual([1]);
    expect(pagesWith(pages, "head-two")).toHaveLength(1);
    expect(pagesWith(pages, "head-two")[0]).toBeGreaterThan(1);
    expect(pagesWith(pages, "quokka")).toEqual([pages.length]);
  });
});
