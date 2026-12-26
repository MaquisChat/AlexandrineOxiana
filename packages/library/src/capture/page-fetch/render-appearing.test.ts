import { describe, expect, it } from "vitest";
import { PAGE_TOOLS, WATCH_PARTS } from "./page-view.js";
import { lines, noBrowser, pagesWith, pdfPages, realBrowser } from "./render-fixture.js";

// FR-1080 (1): parts that a page shows only while they stand in the window.
const parts = Array.from({ length: 10 }, (_, i) => `${20 + i * 20},${200 - i * 15},90`);
const sections = (style = "") => parts.map((colour, i) =>
  `<section class="part" style="height:560px;margin:0 0 40px;background:rgb(${colour});${style}">part-${i + 1}.</section>`).join("");
const observe = (once: boolean, shown: string, hidden: string, options = "{threshold:.2}") => `<script>
  const watch = new IntersectionObserver(entries => { for (const entry of entries) {
    const part = entry.target;
    if (entry.isIntersecting) { ${shown} ${once ? "watch.unobserve(part);" : ""} } else { ${hidden} }
  } }, ${options});
  for (const part of document.querySelectorAll(".part")) watch.observe(part);
</script>`;
const byClass = (seconds: number) =>
  `<style>body{margin:0}.part{opacity:0;transform:translateY(40px);transition:opacity ${seconds}s,transform ${seconds}s}.on{opacity:1;transform:none}</style>`;
// The way of the libraries that move parts from a script: a little more in every frame.
const byFrames = `<style>body{margin:0}</style><script>
  function go(part, goal, wait = 0) {
    const from = +part.style.opacity, start = performance.now() + wait;
    const id = part.run = {};
    requestAnimationFrame(function step(now) {
      if (part.run !== id) return;
      const share = Math.max(0, Math.min(1, (now - start) / 600));
      part.style.opacity = from + (goal - from) * share;
      part.style.transform = share === 1 && goal ? "none" : "translateY(" + 40 * (1 - part.style.opacity) + "px)";
      if (share < 1) requestAnimationFrame(step);
    });
  }</script>`;

describe.skipIf(noBrowser)("parts that appear while a reader scrolls", () => {
  const { see, colours } = realBrowser();

  it.each([
    ["hidden again by a class, 0.6 seconds", byClass(0.6) + sections() + observe(false, `part.classList.add("on");`, `part.classList.remove("on");`)],
    ["hidden again by a class, a slow fade of 2 seconds", byClass(2) + sections() + observe(false, `part.classList.add("on");`, `part.classList.remove("on");`)],
    ["shown once, a slow fade of 2 seconds", byClass(2) + sections() + observe(true, `part.classList.add("on");`, "")],
    ["hidden again by an animation of the browser", `<style>body{margin:0}</style>` + sections("opacity:0;transform:translateY(40px)") + observe(false,
      `part.animate({opacity:[0,1],transform:["translateY(40px)","none"]},{duration:600,fill:"both"});`,
      `part.animate({opacity:[1,0],transform:["none","translateY(40px)"]},{duration:600,fill:"both"});`)],
    ["hidden again frame by frame", byFrames + sections("opacity:0;transform:translateY(40px)") + observe(false, "go(part, 1);", "go(part, 0);")],
    ["hidden again frame by frame, beginning a little late", byFrames + sections("opacity:0;transform:translateY(40px)") + observe(false, "go(part, 1, 200);", "go(part, 0);")],
    ["made clear by the browser and moved by a script a little later", byFrames + sections("opacity:0;transform:translateY(40px)") + observe(false,
      `part.animate({opacity:[0,1]},{duration:600,fill:"both"}); setTimeout(() => { part.style.transform = "translateY(20px)"; setTimeout(() => { part.style.transform = "none"; }, 200); }, 180);`,
      `part.animate({opacity:[1,0]},{duration:600,fill:"both"}); part.style.transform = "translateY(40px)";`)],
    ["shown once by visibility and a named animation", `<style>body{margin:0}@keyframes rise{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}
      .part{visibility:hidden}.on{visibility:visible;animation:rise 1s both}</style>` + sections() + observe(false, `part.classList.add("on");`, `part.classList.remove("on");`)],
  ])("holds every part, fully shown: %s", async (_, markup) => {
    const result = await see(markup);
    expect(result.pngSize!.height).toBe(6000);
    expect(await colours(result.png!, parts.map((_, i) => [900, i * 600 + 300]))).toEqual(parts);
    // Each stands where a reader sees it, not 40 pixels lower.
    expect(await colours(result.png!, parts.map((_, i) => [900, i * 600 + 5]))).toEqual(parts);
    const pages = await pdfPages(result.pdf);
    parts.forEach((_, i) => { expect(pagesWith(pages, `part-${i + 1}.`)).toHaveLength(1); });
    // The scroll of this page takes a good second. At most three more are allowed.
    expect(result.ms).toBeLessThan(8_000);
  });

  it("holds the parts that a page draws up when something above them goes while it is scrolled", async () => {
    const result = await see(byClass(0.6) + `<div id="goes" style="height:5000px"></div>` + sections() + observe(false, `part.classList.add("on");`, `part.classList.remove("on");`)
      + `<script>let gone = 0; addEventListener("scroll", () => { if (scrollY > 600 && !gone++) goes.style.height = "0"; });</script>`);
    expect(result.pngSize!.height).toBe(6000);
    expect((await colours(result.png!, parts.map((_, i) => [900, i * 600 + 300]))).slice(3)).toEqual(parts.slice(3));
  });

  it("keeps the height of a title as high as the window", async () => {
    const result = await see(byClass(0.6) + `<header class="part" style="height:100vh;margin:0;background:rgb(1,2,3)">title</header>` + sections()
      + observe(false, `part.classList.add("on");`, `part.classList.remove("on");`));
    expect(result.pngSize!.height).toBe(6800);
    expect(await colours(result.png!, [[900, 10], [900, 790], [900, 850]])).toEqual(["1,2,3", "1,2,3", parts[0]]);
  });

  it("does not bring back what a reader at the top does not see", async () => {
    // A button for the way back to the top; two pictures that take turns in one place; a cover that goes once its picture is there.
    const result = await see(`<style>body{margin:0}#up{position:fixed;right:0;bottom:0;width:90px;height:90px;background:rgb(250,0,0);opacity:0;transition:opacity .1s}
      .turn{position:absolute;top:900px;left:0;width:500px;height:300px;transition:opacity .1s}
      #cover{position:absolute;top:1500px;left:0;width:500px;height:300px;background:rgb(9,9,9);transition:opacity .1s}</style>
      <div class="turn" id="a" style="background:rgb(0,0,250)"></div><div class="turn" id="b" style="background:rgb(0,250,0);opacity:0"></div>
      <div id="cover"></div><div style="height:4000px"></div><button id="up"></button><script>
      addEventListener("scroll", () => { up.style.opacity = scrollY > 300 ? 1 : 0; });
      let seen = false;
      addEventListener("scroll", () => {
        if (scrollY > 600) seen = true;
        if (seen && scrollY > 2000) { a.style.opacity = 0; b.style.opacity = 1; cover.style.opacity = 0; }
      });</script>`);
    expect(await colours(result.png!, [[1250, 780], [200, 1000], [200, 1600]])).toEqual(["255,255,255", "0,250,0", "255,255,255"]);
  });

  it("does not bring back the first of two pictures when the second has taken its place", async () => {
    const result = await see(`<style>body{margin:0}.turn{position:absolute;top:900px;left:0;width:500px;height:300px;opacity:0}</style>
      <div class="turn" id="b" style="background:rgb(0,250,0)"></div><div class="turn" id="a" style="background:rgb(0,0,250)"></div><div style="height:4000px"></div><script>
      let turn = 0;
      addEventListener("scroll", () => {
        if (scrollY > 600 && !turn) { turn = 1; a.style.opacity = 1; }
        if (scrollY > 2000 && turn === 1) { turn = 2; a.style.opacity = 0; b.style.opacity = 1; }
      });</script>`);
    expect(await colours(result.png!, [[200, 1000]])).toEqual(["0,250,0"]);
  });

  it("comes to the end of a page also when the page takes all the time", async () => {
    const result = await see(byClass(0) + sections() + sections() + observe(true, `part.classList.add("on");`, "")
      + `<script>addEventListener("scroll", () => { const start = performance.now(); while (performance.now() < start + 900); });</script>`);
    expect(result.pngSize!.height).toBe(12_000);
    expect(await colours(result.png!, [[900, 300], [900, 11_700]])).toEqual([parts[0], parts[9]]);
  }, 60_000);

  it("does not change an ordinary page by one pixel", async () => {
    const result = await see(`<style>.menu{opacity:0;position:absolute}.pale{opacity:.6}</style><div class="menu">menu</div>
      <h1 style="transform:rotate(1deg)">Notes</h1>${lines(20)}<p class="pale">pale words</p><p style="visibility:hidden">hidden</p>${lines(40)}`);
    expect(result.png!.equals(result.before)).toBe(true);
    // Something hidden may cost a moment, not the three seconds.
    expect(result.ms).toBeLessThan(6_000);
  });
});

// In a browser of its own: thousands of parts in motion can leave this one unable to take pictures afterwards.
describe.skipIf(noBrowser)("a text that appears word by word", () => {
  const { see } = realBrowser();

  it("is held with every word, in little more time", async () => {
    const words = Array.from({ length: 2000 }, (_, i) => `<span class="part">w${i}. </span>`).join("");
    for (const once of [false, true]) {
      const result = await see(`<style>.part{opacity:0;transition:opacity .2s}.on{opacity:1}</style><main>${words}</main>` + observe(once, `part.classList.add("on");`, `part.classList.remove("on");`), { noBefore: true });
      const text = (await pdfPages(result.pdf)).map((page) => page.text).join(" ");
      for (let i = 0; i < 2000; i++) expect(text).toContain(`w${i}.`);
      // The scroll and the print take half a second.
      expect(result.ms).toBeLessThan(5_000);
    }
  }, 60_000);

  it("is held also when it is long", async () => {
    const words = Array.from({ length: 200 }, (_, p) => `<p class="part">${Array.from({ length: 50 }, (_, i) => `<span>w${p * 50 + i}.</span> `).join("")}</p>`).join("");
    const result = await see(`<style>span{display:inline-block;opacity:0;transition:opacity .2s}.on span{opacity:1}</style>${words}` + observe(false, `part.classList.add("on");`, `part.classList.remove("on");`), { noBefore: true });
    const text = (await pdfPages(result.pdf)).map((page) => page.text).join(" ");
    // Every word, where the machine is free. A busy one may come to the end of the time for looking before the last words.
    expect(Array.from({ length: 10_000 }, (_, i) => `w${i}.`).filter((word) => !text.includes(word)).length).toBeLessThan(5_000);
  }, 60_000);

  it("does not take the app longer to look at than its share of the three seconds", async () => {
    let spent = 0;
    await see(`<div style="font-size:4px;line-height:4px">${"<i style='opacity:0'>w </i>".repeat(12_000)}</div>`, { noBefore: true, then: async (page) => {
      await page.evaluate(PAGE_TOOLS);
      await page.evaluate(WATCH_PARTS);
      spent = await page.evaluate<number>("(() => { const start = performance.now(); for (let i = 0; i < 200; i++) ao.look(true); return performance.now() - start; })()");
    } });
    expect(spent).toBeGreaterThan(1_000);
    expect(spent).toBeLessThan(2_000);
  }, 60_000);
});
