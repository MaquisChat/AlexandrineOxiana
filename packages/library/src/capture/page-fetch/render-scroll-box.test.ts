import { describe, expect, it } from "vitest";
import { lines, noBrowser, pagesWith, pdfPages, realBrowser } from "./render-fixture.js";

// FR-1079 (1): the window stands still and the text scrolls in a box, or a dialog holds the page still.
describe.skipIf(noBrowser)("a page whose text scrolls in a box of its own", () => {
  const { see, colours } = realBrowser();
  const end = `<p id="end" style="height:40px;margin:0;background:rgb(10,200,30)">last-line</p>`;
  const text = lines(80) + end;

  it.each([
    ["one box as high as the window", `<style>html,body{margin:0;height:100%}</style><div style="height:100vh;overflow:auto">${text}</div>`],
    ["a head, a list at the side and the text, in rows and columns", `<style>html,body{margin:0;height:100%;overflow:hidden}
      #app{display:flex;flex-direction:column;height:100vh}#row{display:flex;flex:1 1 0;min-height:0}
      nav{width:250px;overflow:auto}main{flex:1;overflow-y:auto}</style>
      <div id="app"><header style="height:60px">head</header><div id="row"><nav>${"<p>entry</p>".repeat(90)}</nav><main>${text}</main></div></div>`],
    ["a grid with a row of a fixed height", `<style>body{margin:0}#app{display:grid;grid-template-rows:60px calc(100vh - 60px);height:100vh;overflow:hidden}</style>
      <div id="app"><header>head</header><main style="overflow:auto">${text}</main></div>`],
    ["an app that is itself fixed to the window", `<style>body{margin:0}#app{position:fixed;inset:0;overflow:hidden}main{position:absolute;inset:50px 0 0;overflow-y:scroll}</style>
      <div id="app"><header>head</header><main>${text}</main></div>`],
    ["a box inside a component", `<style>html,body{margin:0;height:100%}</style><x-app style="display:block;height:100%"><template shadowrootmode="open">
      <style>div{height:100%;overflow:auto}</style><div><slot></slot></div></template>${text}</x-app>`],
    ["html and body held still by a dialog", `<style>html,body{margin:0;height:100%;overflow:hidden}</style>${text}
      <div role="dialog" style="position:fixed;top:300px;left:300px;width:400px;background:#fff">quokka</div>`],
    ["a body fixed by a dialog", `<style>body{margin:0;position:fixed;width:100%;overflow:hidden}</style>${text}
      <div role="dialog" style="position:fixed;top:300px;left:300px;width:400px;background:#fff">quokka</div>`],
  ])("holds the whole text in picture and PDF: %s", async (name, markup) => {
    const result = await see(markup);
    expect(result.pngSize!.height).toBeGreaterThan(3000);
    // The coloured last line stands near the end of the picture.
    const { height } = result.pngSize!;
    const column = Array.from({ length: 60 }, (_, i) => [900, height - 1 - i * 10] as [number, number]);
    expect(await colours(result.png!, column)).toContain("10,200,30");
    const pages = await pdfPages(result.pdf);
    for (const word of ["line-1 ", "line-40 ", "line-80 ", "last-line"]) expect(pagesWith(pages, word), word).toHaveLength(1);
    if (name.includes("dialog")) expect(pagesWith(pages, "quokka")).toEqual([1]);
    // The kept HTML has the page's own limits.
    expect(result.html).not.toContain("!important");
  });

  it("wakes what loads late inside the box", async () => {
    const result = await see(`<style>html,body{margin:0;height:100%}</style><div id="box" style="height:100vh;overflow:auto">${lines(60)}
      <p id="late">not yet</p>${lines(20)}</div><script>new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting) late.textContent = "arrived";
      }).observe(late)</script>`);
    expect(result.html).toContain("arrived");
    expect(pagesWith(await pdfPages(result.pdf), "arrived")).toHaveLength(1);
  });

  it("does not change an ordinary page with small boxes by one pixel", async () => {
    const result = await see(`<h1>Notes</h1>${lines(12)}
      <pre style="height:200px;overflow:auto">${"code\n".repeat(90)}</pre>
      <div style="height:300px;overflow-y:scroll;width:300px">${"<p>message</p>".repeat(40)}</div>
      <div style="max-height:150px;overflow:hidden">${lines(8)}</div>
      <div style="height:90px;overflow:auto">${"<span>tag</span> ".repeat(900)}</div>${lines(12)}`);
    expect(result.png!.equals(result.before)).toBe(true);
  });

  it("leaves a small box alone on a page that needs no scrolling", async () => {
    const result = await see(`<h1>Notes</h1><p>${"short text ".repeat(20)}</p><pre style="height:200px;overflow:auto">${"some code here\n".repeat(90)}</pre>`);
    expect(result.png!.equals(result.before)).toBe(true);
  });
});
