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

  // Light text would stand on white paper without the layer behind it.
  it.each([
    ["an element", `<div style="position:fixed;inset:0;background:#112233;z-index:-1"></div>${lines(60)}`],
    ["drawn from the style sheet", `<style>body::before{content:"";position:fixed;inset:0;background:#112233;z-index:-1}</style>${lines(60)}`],
    ["an element under text with a place of its own", `<div style="position:fixed;inset:0;background:#112233;pointer-events:none"></div><main style="position:relative">${lines(60)}</main>`],
    ["drawn from the style sheet under text with a place of its own",
      `<style>body::before{content:"";position:fixed;inset:0;background:#112233}</style><main style="position:relative;z-index:1">${lines(60)}</main>`],
    ["an element without an order of its own, under text in a component", `<div style="position:fixed;inset:0;background:#112233"></div>
      <x-part style="display:block;position:relative"><template shadowrootmode="open">${lines(60)}</template></x-part>`],
    ["an element in a component of its own", `<x-ground><template shadowrootmode="open"><div style="position:fixed;inset:0;background:#112233"></div></template></x-ground>
      <main style="position:relative">${lines(60)}</main>`],
    ["an element inside the part that holds the bare lines", `<main style="position:relative;z-index:0"><div style="position:fixed;inset:0;background:#112233;z-index:-1"></div>
      ${Array.from({ length: 150 }, (_, i) => `bare-${i + 1} some words<br>`).join("")}</main>`],
    ["an element over a single hidden word", `<p style="position:absolute;top:0;left:0;right:0;height:800px;margin:0;z-index:-2">ghost</p>
      <div style="position:fixed;inset:0;background:#112233;z-index:-1"></div>${lines(60)}`],
    ["an element, where the first window holds no words", `<div style="position:fixed;inset:0;background:#112233"></div>
      <main style="position:relative"><div style="height:100vh"></div>${lines(60)}</main>`],
    ["an element, where the first window holds words for screen readers only", `<a style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">Skip</a>
      <div style="position:fixed;inset:0;background:#112233"></div><main style="position:relative"><div style="height:100vh"></div>${lines(60)}</main>`],
    ["an element, where only a fixed head has words in the first window", `<div style="position:fixed;inset:0;background:#112233"></div>
      <header style="position:fixed;top:0;left:0">head</header><main style="position:relative"><div style="height:120vh"></div>${lines(60)}</main>`],
  ])("keeps a layer behind the text on every page: %s", async (_, markup) => {
    const pages = await pdfPages((await see(`<style>body{color:#fff}</style>${markup}`)).pdf);
    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages) expect(page.fills).toContain("#112233");
  });

  it("prints a layer behind the text once when it has words of its own", async () => {
    const pages = await pdfPages((await see(`<div style="position:fixed;inset:0;z-index:-1;background:#ddeeff">quokka</div>${lines(60)}`)).pdf);
    expect(pages.length).toBeGreaterThan(2);
    expect(pagesWith(pages, "quokka")).toEqual([1]);
  });

  it.each([
    ["an element", `<div style="position:fixed;inset:0;background:#112233;pointer-events:none"></div>`],
    ["drawn from the style sheet", `<style>body::after{content:"";position:fixed;inset:0;background:#112233}</style>`],
    ["behind a dialog", `<div style="position:fixed;inset:0;z-index:9"><div style="position:fixed;inset:0;z-index:-1;background:#112233"></div>quokka</div>`],
    ["behind a dialog, where the text begins below the first window",
      `<style>main{margin-top:850px}</style><div style="position:fixed;inset:0;z-index:9"><div style="position:fixed;inset:0;z-index:-1;background:#112233"></div>quokka</div>`],
    ["over all but one line", `<h1 style="position:absolute;top:0;z-index:9;margin:0">wombat</h1><div style="position:fixed;inset:0;background:#112233"></div>`],
    ["over the text, which begins below the first window", `<style>main{margin-top:850px}</style><div style="position:fixed;inset:0;background:#112233"></div>`],
  ])("prints a layer over the text on the first page only: %s", async (_, markup) => {
    const pages = await pdfPages((await see(`<main>${lines(60)}</main>${markup}`)).pdf);
    expect(pages.map((page) => page.fills.includes("#112233"))).toEqual(pages.map((_, i) => i === 0));
  });

  // The sheet is narrower than the window: there a site shows what it made for small screens.
  it.each([
    ["a bar that stands in the page on wide screens", [1], `<style>.bar{height:80px}@media(max-width:991px){.bar{position:fixed;top:0;left:0;right:0}}</style><div class="bar">quokka</div>`],
    ["a bar that wide screens do not show", [], `<style>.bar{display:none}@media(max-width:991px){.bar{display:block;position:fixed;bottom:0;left:0;right:0}}</style><div class="bar">quokka</div>`],
    ["a bar in a component", [1], `<x-bar><template shadowrootmode="open"><style>@media(max-width:991px){div{position:fixed;top:0}}</style><div>quokka</div></template></x-bar>`],
    ["a bar drawn from the style sheet", [], `<style>@media(max-width:991px){main::after{content:"quokka";position:fixed;top:0;left:0}}</style>`],
    ["a line drawn from the style sheet that stands in the page on wide screens", [1], `<style>.bar::after{content:"quokka"}@media(max-width:991px){.bar::after{position:fixed;top:0;left:0}}</style><div class="bar"></div>`],
  ])("prints what is fixed on narrow screens only as the picture shows it: %s", async (_, where, markup) => {
    const pages = await pdfPages((await see(`${markup}<main>${lines(60)}</main>`)).pdf);
    expect(pages.length).toBeGreaterThan(2);
    expect(pagesWith(pages, "quokka")).toEqual(where);
  });

  // The usual menu for small screens: it waits beside the sheet, or unseen over it, until a reader opens it.
  const links = Array.from({ length: 8 }, (_, i) => `<a>entry-${i + 1}.</a> `).join("");
  const head = (rules: string, more = "") => `<style>body{margin:0}header{height:60px;display:flex;${more}}main{padding-top:80px}
    @media(max-width:900px){nav{position:fixed;top:0;height:100vh;background:#99ccff;display:flex;flex-direction:column;${rules}}}</style>
    <header>head<nav>${links}</nav></header><main>${lines(60)}</main>`;
  const side = (rules: string) => `<style>body{margin:0}.row{display:flex}aside{width:280px;background:#99ccff}main{flex:1;min-width:0}
    @media(max-width:900px){.row{display:block}aside{position:fixed;top:0;left:0;height:100vh;${rules}}}</style>
    <div class="row"><aside>${links}</aside><main>${lines(60)}</main></div>`;
  it.each([
    ["to the left, in a fixed head", head("left:-100%;width:80%", "position:fixed;top:0;left:0;right:0")],
    ["to the right, in a head in the page", head("right:-300px;width:300px")],
    ["shifted away, slowly", head("left:0;width:80%;transform:translateX(-100%);transition:transform .3s")],
    ["shifted away, a list at the side", side("transform:translateX(-100%)")],
    ["shifted away slowly, a list at the side", side("transform:translateX(-100%);transition:all .3s")],
    ["unseen, a list at the side", side("width:100%;opacity:0;visibility:hidden")],
  ])("does not open in the print the menu that narrow screens keep closed: %s", async (_, markup) => {
    const pages = await pdfPages((await see(markup)).pdf);
    const plain = await pdfPages((await see(markup.replace("</style>", "@media(max-width:900px){nav,aside{display:none!important}}</style>"))).pdf);
    expect(pages.map((page) => page.text)).toEqual(plain.map((page) => page.text));
    expect(pages[0]!.items.map((item) => Math.round(item.top))).toEqual(plain[0]!.items.map((item) => Math.round(item.top)));
    for (const page of pages) expect(page.fills).not.toContain("#99ccff");
  });

  // Placed absolutely at the right of a wide page, and a bar at the foot of a narrow screen.
  it.each([
    ["by its distance from the right", "right:20px;width:200px"],
    ["by its distance from both sides", "left:1050px;right:20px"],
  ])("does not let a box that narrow screens fix as a bar run over the edge of the sheet: %s", async (_, place) => {
    const page = (box: string) => `<style>body{margin:0;font:16px/20px sans-serif}main{position:relative}.box{position:absolute;top:100px;${place};background:#fc0}
      @media(max-width:900px){.box{position:fixed;top:auto;bottom:0;left:0;right:0;width:auto}}</style><main>${lines(60)}${box}</main>`;
    const plain = await pdfPages((await see(page(""))).pdf);
    const pages = await pdfPages((await see(page(`<div class="box">${links}</div>`))).pdf);
    expect(pages.length).toBe(plain.length);
    expect(pages[0]!.items[0]!.size).toBeCloseTo(plain[0]!.items[0]!.size, 3);
    for (let i = 1; i <= 8; i++) expect(pagesWith(pages, `entry-${i}.`)).toEqual([1]);
  });

  it("keeps the places that a box has by itself, where narrow screens fix it", async () => {
    // Held by the foot of its frame, which is higher on the narrower sheet.
    const foot = await pdfPages((await see(`<style>body{margin:0}section{position:relative}.box{position:absolute;bottom:0;right:0}@media(max-width:900px){.box{position:fixed;top:0;bottom:auto}}</style>
      <section>${lines(12)}<div class="box">quokka</div></section>${lines(40)}`)).pdf);
    const top = (word: string) => foot[0]!.items.find((item) => item.text.includes(word))!.top;
    expect(pagesWith(foot, "quokka")).toEqual([1]);
    expect(top("quokka")).toBeGreaterThan(top("line-12 "));
    // A head beside a list stays beside it.
    const head = await pdfPages((await see(`<style>body{margin:0}nav{width:250px}header{position:absolute;left:250px;right:0;top:0;height:60px;background:#00f}@media(max-width:900px){header{position:fixed}}</style>
      <header>quokka</header><nav>wombat</nav><main style="margin-left:250px;padding-top:60px">${lines(60)}</main>`)).pdf);
    const left = (word: string) => head[0]!.items.find((item) => item.text.includes(word))!.left;
    expect(left("quokka") - left("wombat")).toBeCloseTo(250, 0);
    // A box that begins beyond the sheet comes in from the right, as wide as it was.
    const side = await pdfPages((await see(`<style>body{margin:0}.box{position:absolute;left:900px;right:0;top:300px}@media(max-width:900px){.box{position:fixed;left:0}}</style>
      <div class="box">quokka</div><p style="float:right;width:380px;margin:0">wombat</p><main style="clear:both;padding-top:400px">${lines(40)}</main>`)).pdf);
    const at = (word: string) => side[0]!.items.find((item) => item.text.includes(word))!.left;
    expect(at("quokka")).toBeCloseTo(at("wombat"), -1);
    // One with much text at the right is no narrow column over the text below it.
    const much = await pdfPages((await see(`<style>body{margin:0}.box{position:absolute;left:600px;right:0;top:0}@media(max-width:900px){.box{position:fixed;top:auto;bottom:0;left:0}}</style>
      <div class="box">${"tern ".repeat(60)}boxend</div><main style="padding-top:150px">${lines(40)}</main>`)).pdf);
    const down = (word: string) => much[0]!.items.find((item) => item.text.includes(word))!.top;
    expect(down("boxend")).toBeLessThan(down("line-1 "));
    // Nor is one that begins further left cut at the other side.
    for (const place of ["left:300px;right:120px", "left:450px;right:100px"]) {
      const wide = await pdfPages((await see(`<style>body{margin:0}.box{position:absolute;${place};top:0}@media(max-width:800px){.box{position:fixed;top:auto;bottom:0;left:0}}</style>
        <div class="box">${"tern ".repeat(150)}boxend</div><main style="padding-top:400px">${lines(40)}</main>`)).pdf);
      expect(wide.flatMap((page) => page.items).map((item) => item.text).join(" ").match(/tern/g), place).toHaveLength(150);
    }
  });

  it("gives a list that a wide page moves, and a narrow screen fixes elsewhere, the place it has in the picture", async () => {
    const pages = await pdfPages((await see(`<style>body{margin:0}aside{transform:translateY(300px)}@media(max-width:900px){aside{position:fixed;top:0;left:0;transform:none}}</style>
      <aside>quokka</aside><main style="padding-top:400px">${lines(60)}</main>`)).pdf);
    expect(pagesWith(pages, "quokka")).toEqual([1]);
    expect(Math.abs(pages[0]!.items.find((item) => item.text.includes("quokka"))!.top - 310)).toBeLessThan(20);
  });

  it("gives a list that narrow screens fix as high as the window no page of its own", async () => {
    const pages = await pdfPages((await see(side("width:60px"))).pdf);
    expect(pagesWith(pages, "entry-1.")).toEqual([1]);
    expect(pagesWith(pages, "line-1 ")).toEqual([1]);
    expect(pages[0]!.items.find((item) => item.text.includes("line-1 "))!.top).toBeLessThan(200);
  });

  it("does not let a fixed list that is taller than the first page run on over the second", async () => {
    const pages = await pdfPages((await see(`<main>${lines(60)}</main><nav style="position:fixed;top:0;right:0;width:160px;background:#fc0">
      ${Array.from({ length: 60 }, (_, i) => `<div style="height:40px">entry-${i + 1}.</div>`).join("")}</nav>`)).pdf);
    expect(pagesWith(pages, "entry-1.")).toEqual([1]);
    for (const page of pages.slice(1)) expect(page.text).not.toContain("entry-");
  });
});
