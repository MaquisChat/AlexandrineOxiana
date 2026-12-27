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
      nav{width:250px;overflow:auto;background:rgb(250,200,10)}main{flex:1;overflow-y:auto}</style>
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
    // The list at the side keeps the height of the window.
    if (name.includes("list")) expect(await colours(result.png!, [[100, 780], [100, 850], [100, 2500]])).toEqual(["250,200,10", "255,255,255", "255,255,255"]);
    // The kept HTML has the page's own limits.
    expect(result.html).not.toContain("!important");
  });

  it("does not lift a second tall box that holds a third of the text", async () => {
    const result = await see(`<style>html,body{margin:0;height:100%}#app{display:flex;height:100vh}#app>*{overflow:auto}</style>
      <div id="app"><main style="flex:1">${text}</main><aside style="width:400px;background:rgb(250,200,10)">${lines(40).replaceAll("line-", "side-")}</aside></div>`);
    expect(result.pngSize!.height).toBeGreaterThan(3000);
    expect(await colours(result.png!, [[1000, 795], [1000, 805], [1000, 2500]])).toEqual(["250,200,10", "255,255,255", "255,255,255"]);
    expect(pagesWith(await pdfPages(result.pdf), "last-line")).toHaveLength(1);
  });

  // In a frame without a position of its own the bar starts from the window.
  it.each([
    ["absolute", "position:relative", "position:absolute"],
    ["fixed to the window", "position:relative", "position:fixed"],
    ["absolute, in a frame without one", "", "position:absolute"],
    ["fixed to the window, in a frame without one", "", "position:fixed"],
  ])("keeps the head and the bar of a frame in which the box has a place of its own: %s", async (_, frame, box) => {
    const result = await see(`<style>html,body{margin:0;height:100%}#w{${frame};height:100%}header{height:60px;background:rgb(1,2,250)}
      main{${box};top:60px;bottom:120px;left:0;right:0;overflow:auto}#bar{position:absolute;bottom:0;left:0;right:0;height:120px;background:rgb(250,200,10)}</style>
      <div id="w"><header>quokka</header><main>${text}</main><div id="bar">wombat</div></div>`);
    const { height } = result.pngSize!;
    expect(height).toBeGreaterThan(3000);
    expect(await colours(result.png!, [[900, 5], [900, 55], [900, height - 125], [900, height - 115], [900, height - 5]]))
      .toEqual(["1,2,250", "1,2,250", "10,200,30", "250,200,10", "250,200,10"]);
    // The bar's old place, between its letters.
    expect(await colours(result.png!, [[900, 685], [900, 795]])).not.toContain("250,200,10");
    const pages = await pdfPages(result.pdf);
    for (const word of ["quokka", "wombat", "line-1 ", "last-line"]) expect(pagesWith(pages, word), word).toHaveLength(1);
    // On the narrower sheet the text is longer: the bar follows it there too.
    const place = (word: string) => pagesWith(pages, word)[0]! * 2000 + pages[pagesWith(pages, word)[0]! - 1]!.items.find((item) => item.text.includes(word))!.top;
    expect(place("wombat")).toBeGreaterThan(place("last-line"));
  });

  it.each([
    ["beside a fixed list", 250, 0, `<nav style="position:fixed;top:0;left:0;width:250px;height:100%;background:rgb(250,200,10)">quokka</nav>`, "margin-left:250px", "left:250px;right:0;top:0;bottom:0"],
    ["under a head in the page", 0, 60, `<header style="height:60px;background:rgb(1,2,250)">quokka</header>`, "border-top:0 solid", "left:0;width:100%;top:60px;bottom:0"],
  ])("keeps a box fixed to the window at its place in a frame that begins elsewhere: %s", async (_, left, top, before, frame, box) => {
    const result = await see(`<style>html,body{margin:0;height:100%}#w{position:relative;${frame}}main{position:fixed;${box};overflow:auto;background:rgb(200,220,240)}</style>
      ${before}<div id="w"><main>${text}</main></div>`);
    const { height } = result.pngSize!;
    expect(height).toBeGreaterThan(3000);
    const [ground, x, y] = ["200,220,240", left + 3, top + 3];
    expect(await colours(result.png!, [[x, y], [1277, y], [x, 1500], [1277, 1500]])).toEqual([ground, ground, ground, ground]);
    if (left) expect(await colours(result.png!, [[left - 3, 700]])).toEqual(["250,200,10"]);
    if (top) expect(await colours(result.png!, [[600, top - 3]])).toEqual(["1,2,250"]);
    const pages = await pdfPages(result.pdf);
    for (const word of ["quokka", "line-1 ", "last-line"]) expect(pagesWith(pages, word), word).toHaveLength(1);
  });

  // What the element itself, or one around it, is moved by must not count twice.
  it.each([
    ["centred by a shift of its own", 240, 1040, `<div style="position:relative"><main style="position:fixed;top:0;bottom:0;left:50%;width:100%;max-width:800px;transform:translateX(-50%);overflow:auto">${text}</main></div>`],
    ["in a part of the page that holds it to itself", 250, 1280, `<div style="position:relative;height:100%"><nav style="position:absolute;width:250px">list</nav>
      <div style="margin-left:250px;height:100%;transform:translateZ(0)"><main style="position:fixed;inset:0;overflow:auto">${text}</main></div></div>`],
    ["in a frame with an edge", 270, 1260, `<div style="position:relative;margin-left:250px;border:20px solid #000;height:300px"><main style="position:fixed;top:0;bottom:0;left:270px;right:20px;overflow:auto">${text}</main></div>`],
    ["as wide as the window without a list", 250, 1280, `<div style="position:relative;margin-left:250px;height:300px"><main style="position:fixed;top:0;bottom:0;left:250px;width:calc(100% - 250px);overflow:auto">${text}</main></div>`],
    ["in a frame wider than the window", 250, 1280, `<div style="position:relative;min-width:1400px;height:300px"><main style="position:fixed;top:0;bottom:0;left:250px;right:0;overflow:auto">${text}</main></div>`],
    ["in a frame that reaches over the window's sides", 0, 1280, `<div style="position:relative;margin:0 -30px;height:300px"><main style="position:fixed;inset:0;overflow:auto">${text}</main></div>`],
    ["in a centred frame, all over the window", 0, 1280, `<div style="position:relative;max-width:1000px;margin:0 auto;height:300px"><main style="position:fixed;inset:0;overflow:auto">${text}</main></div>`],
    ["in a frame at the right", 250, 1280, `<div style="position:relative;margin-left:60%;height:300px"><main style="position:fixed;top:0;bottom:0;left:250px;right:0;overflow:auto">${text}</main></div>`],
    ["in a part of the page that contains its layout", 250, 1280, `<div style="position:relative;height:100%"><nav style="position:absolute;width:250px">list</nav><div style="margin-left:250px;height:100%;contain:layout"><main style="position:fixed;inset:0;overflow:auto">${text}</main></div></div>`],
    ["in a frame within a part that is moved", 350, 1280, `<div style="position:relative;margin-left:100px"><div style="margin-left:150px;transform:translateZ(0)"><div style="position:relative;margin:0 0 0 100px;height:300px"><main style="position:fixed;top:0;height:700px;left:100px;right:0;overflow:auto">${text}</main></div></div></div>`],
    ["in a page whose body stands beside a list", 250, 1280, `<style>body{position:relative;margin:60px 0 0 250px!important}</style><main style="position:fixed;top:0;bottom:0;left:250px;right:0;overflow:auto">${text}</main>`],
    ["in a centred body, all over the window", 0, 1280, `<style>body{position:relative;max-width:1000px;margin:0 auto!important}</style><main style="position:fixed;inset:0;overflow:auto">${text}</main>`],
    ["in the middle by its margins, in a frame that begins elsewhere", 240, 1040, `<div style="position:relative;margin-left:100px;height:300px"><main style="position:fixed;top:0;bottom:0;left:0;right:0;width:800px;margin:0 auto;overflow:auto">${text}</main></div>`],
  ])("keeps a fixed box at its place: %s", async (_, left, right, markup) => {
    const result = await see(`<style>html,body{margin:0;height:100%}main{background:rgb(200,220,240);padding:0 8px;box-sizing:border-box}</style>${markup}`);
    expect(result.pngSize!.height).toBeGreaterThan(2500);
    expect(await colours(result.png!, [[left + 2, 1500], [right - 3, 1500]])).toEqual(["200,220,240", "200,220,240"]);
    if (left) expect(await colours(result.png!, [[left - 30, 1500]])).toEqual(["255,255,255"]);
    // No line is cut at a side: each paragraph begins and ends with a whole word.
    const pages = await pdfPages(result.pdf);
    for (const word of ["line-1 ", "last-line"]) expect(pagesWith(pages, word), word).toHaveLength(1);
    expect(await colours(result.png!, [[left + 2, 2]])).toEqual(["200,220,240"]);
    // On the sheet the text is no narrow column.
    expect(pages.length).toBeLessThan(9);
  });

  // On the sheet no line may be cut, and the text be no narrow column: [the pane, the frame, the page].
  it.each([
    ["at the right, with a width", "right:0;width:600px", "max-width:1000px;margin:0 auto", ""],
    ["at the right with a gap, with a width", "right:20px;width:600px", "max-width:1000px;margin:0 auto", ""],
    ["at the right beside a map", "right:0;width:400px", "min-width:1000px", ""],
    ["wide, at the right", "right:0;width:700px", "max-width:1140px;margin:0 auto", ""],
    ["wider than the sheet leaves room for", "left:250px;width:1000px", "max-width:1000px;margin:0 auto", ""],
    ["at the left in a page from right to left", "left:0;width:600px", "min-width:1000px", "direction:rtl"],
    ["at the left in a centred page from right to left", "left:0;width:600px", "max-width:1000px;margin:0 auto", "direction:rtl"],
    ["one half of the window", "right:0;width:50%", "min-width:1000px", ""],
    ["as wide as it may be", "left:0;width:100%;max-width:800px", "min-width:1000px", ""],
    ["with a width that is worked out", "left:0;width:min(900px,100%)", "max-width:1000px;margin:0 auto", ""],
    ["beside a list, in the middle", "left:250px;right:0", "max-width:1000px;margin:0 auto", ""],
    ["in another pane", "", "", ""],
  ])("shows every word of a fixed box on the sheet: %s", async (_, pane, frame, page) => {
    const words = Array.from({ length: 60 }, (_, i) => `<p>line-${i} ${"water ".repeat(14)}</p>`).join("");
    const result = await see(`<style>html,body{margin:0;height:100%;${page}}#w{position:relative;height:300px;${frame}}main{position:fixed;top:0;bottom:0;${pane};overflow:auto}</style>` + (pane
      ? `<div id="w"><main>${words}</main></div>`
      : `<div style="position:relative;max-width:1000px;margin:0 auto"><div style="position:fixed;inset:0"><main style="top:60px;left:250px;right:0">${words}</main></div></div>`));
    const pages = await pdfPages(result.pdf);
    expect(pages.map((p) => p.items.map((item) => item.text).join(" ")).join(" ").match(/water/g)).toHaveLength(840);
    expect(pages.length).toBeLessThan(6);
    // What stands beside a list stays beside it.
    if (!pane || pane.startsWith("left:250px;right")) expect(Math.round(Math.min(...pages.flatMap((p) => p.items.map((item) => item.left))))).toBe(250);
  });

  // On the sheet a fixed box stands where the page puts it in a window of that width: [the page, its text from, to].
  it.each([
    ["beside a panel at the right", `<div style="position:relative;height:100%"><main style="position:fixed;top:0;bottom:0;left:0;right:300px">TEXT</main><aside style="position:fixed;top:0;right:0;width:300px;height:100%">panel</aside></div>`, 0, 494],
    ["beside two lists", `<div style="position:relative;height:100%"><main style="position:fixed;top:0;bottom:0;left:580px;right:0">TEXT</main><nav style="position:fixed;top:0;left:0;width:580px;height:100%">panel</nav></div>`, 580, 794],
    ["in the middle, narrower than the sheet", `<div style="position:relative;height:100%"><main style="position:fixed;top:0;bottom:0;left:50%;width:640px;transform:translateX(-50%)">TEXT</main></div>`, 77, 717],
    ["where a narrow window has no list", `<style>@media(max-width:900px){nav{display:none}main{left:0!important}}</style><nav style="position:fixed;top:0;left:0;width:250px;height:100%">list</nav><div style="position:relative;height:100%"><main style="position:fixed;top:0;bottom:0;left:250px;right:0">TEXT</main></div>`, 0, 794],
    ["wider than the sheet, in the middle by a margin", `<main style="position:fixed;top:0;bottom:0;left:50%;width:1000px;margin-left:-500px">TEXT</main>`, 0, 794],
    ["over its right edge", `<div style="position:relative;height:100%"><main style="position:fixed;top:0;bottom:0;left:300px;width:700px">TEXT</main></div>`, 300, 794],
    ["where a narrow window has no list, and the change slides", `<style>main{left:250px;transition:left 5s}@media(max-width:900px){nav{display:none}main{left:0}}</style><nav style="position:fixed;top:0;left:0;width:250px;height:100%">list</nav><div style="position:relative;height:100%"><main style="position:fixed;top:0;bottom:0;right:0">TEXT</main></div>`, 0, 794],
    ["beyond the sheet", `<div style="position:relative;height:100%"><main style="position:fixed;top:0;bottom:0;left:850px;right:0">TEXT</main></div>`, 595, 794],
  ])("puts a fixed box on the sheet as a window of that width does: %s", async (_, page, from, to) => {
    const words = Array.from({ length: 21 }, (_, i) => `<p>line-${i} ${"water ".repeat(40)}</p>`).join("");
    const items = (await pdfPages((await see(`<style>html,body{margin:0;height:100%}main{overflow:auto}</style>${page.replace("TEXT", words)}`)).pdf)).flatMap((p) => p.items);
    const lines = items.filter((item) => /line|water/.test(item.text));
    expect(lines.map((item) => item.text).join(" ").match(/water/g)).toHaveLength(840);
    expect(Math.round(Math.min(...lines.map((item) => item.left)))).toBe(from);
    const end = Math.max(...lines.map((item) => item.left + item.width));
    expect(end).toBeLessThan(to + 1);
    expect(end).toBeGreaterThan(to - 60);
  });

  // The usual dialogs over a short page: the first line stands where the window shows it, and none is lost.
  it.each([
    ["shifted back by half its size", `<div role="dialog" style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:800px;height:640px;overflow:auto;TINT">TEXT</div>`],
    ["shifted by a property of its own, placed absolutely", `<div role="dialog" style="position:absolute;top:50%;left:50%;translate:-50% -50%;width:800px;height:640px;overflow:auto;TINT">TEXT</div>`],
    ["in the middle of a layer", `<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center"><div role="dialog" style="width:800px;height:640px;overflow:auto;TINT">TEXT</div></div>`],
    ["in the middle of a grid", `<div style="position:fixed;inset:0;display:grid;place-items:center"><div role="dialog" style="width:800px;height:640px;overflow:auto;TINT">TEXT</div></div>`],
    ["in the middle of a grid as high as the window", `<div style="position:fixed;inset:0;overflow:auto"><div style="display:grid;place-items:center;height:800px"><div role="dialog" style="width:800px;height:640px;overflow:auto;TINT">TEXT</div></div></div>`],
    ["in the middle of a column", `<div style="position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center"><div role="dialog" style="width:800px;height:640px;overflow:auto;TINT">TEXT</div></div>`],
    ["half-way down, back by half its height", `<div style="position:fixed;inset:0"><div role="dialog" style="position:relative;top:50%;transform:translateY(-50%);margin:0 auto;width:800px;height:640px;overflow:auto;TINT">TEXT</div></div>`],
    ["shifted back by half its size, the text placed below a head", `<div role="dialog" style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:800px;height:640px;TINT"><div style="height:50px;text-align:right">Title</div><div style="position:absolute;top:50px;bottom:0;left:0;right:0;overflow:auto">TEXT</div></div>`],
    ["shifted by a property of its own, the text placed below a head", `<div role="dialog" style="position:fixed;top:50%;left:50%;translate:-50% -50%;width:800px;height:640px;TINT"><div style="height:50px;text-align:right">Title</div><div style="position:absolute;top:50px;bottom:0;left:0;right:0;overflow:auto">TEXT</div></div>`],
    ["on an enlarged page", `<style>html{zoom:1.25}</style><div role="dialog" style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:640px;height:512px;overflow:auto;TINT">TEXT</div>`],
    ["in the middle by its margins", `<div style="position:fixed;inset:0;display:flex"><div role="dialog" style="margin:auto;width:800px;height:640px;overflow:auto;TINT">TEXT</div></div>`],
  ])("keeps a dialog in its place: %s", async (_, page) => {
    const words = Array.from({ length: 60 }, (_, i) => `<p>line-${i} ${"water ".repeat(14)}</p>`).join("");
    const { png, pdf } = await see(`<style>html,body{margin:0;height:100%}</style>${page.replace("TINT", "background:rgb(200,220,240)").replace("TEXT", words)}`);
    expect(await colours(png!, [[300, 77], [300, 83], [237, 83], [243, 83]])).toEqual(["255,255,255", "200,220,240", "255,255,255", "200,220,240"]);
    const text = (await pdfPages(pdf)).map((p) => p.items.map((item) => item.text).join(" ")).join(" ");
    expect(text.match(/water/g)).toHaveLength(840);
    expect(text).toContain("line-0 ");
  });

  it("keeps a dialog at its height when its text ends within the window", async () => {
    const words = Array.from({ length: 20 }, (_, i) => `<p>line-${i} ${"water ".repeat(14)}</p>`).join("");
    const { png } = await see(`<style>html,body{margin:0;height:100%}</style><div style="position:fixed;inset:0;overflow:auto"><div style="display:grid;place-items:center;height:800px"><div role="dialog" style="width:800px;height:640px;overflow:auto;background:rgb(200,220,240)">${words}</div></div></div>`);
    expect(await colours(png!, [[300, 77], [300, 83]])).toEqual(["255,255,255", "200,220,240"]);
  });

  // What cannot be broken is not cut off by the narrower sheet: the page is printed smaller.
  it.each([
    ["a pane of a fixed width", "left:160px;width:960px", `<div style="width:940px">TEXT</div>`],
    ["a table in a wide dialog shifted back by half its width", "left:50%;transform:translateX(-50%);width:900px", `<table><tr>${Array.from({ length: 9 }, (_, i) => `<td style="min-width:95px">cell-${i}</td>`).join("")}</tr></table>TEXT`],
    ["a table in a wide dialog", "left:0;right:0;margin:0 auto;width:1000px", `<table><tr>${Array.from({ length: 9 }, (_, i) => `<td style="min-width:100px">cell-${i}</td>`).join("")}</tr></table>TEXT`],
  ])("shows on the sheet every word of %s", async (_, pane, inner) => {
    const words = Array.from({ length: 60 }, (_, i) => `<p>line-${i} ${"water ".repeat(13)}end-${i}</p>`).join("");
    const { pdf } = await see(`<style>html,body{margin:0;height:100%}main{position:fixed;top:0;bottom:0;overflow:auto;${pane}}</style><main>${inner.replace("TEXT", words)}</main>`);
    const text = (await pdfPages(pdf)).map((p) => p.items.map((item) => item.text).join(" ")).join(" ");
    expect(text.match(/water/g)).toHaveLength(780);
    expect(text.match(/end-\d+/g)).toHaveLength(60);
    if (inner.includes("cell")) expect(text.match(/cell-\d/g)).toHaveLength(9);
  });

  // Wide things make a pane no wider where that would cost other text: beside a column, and in a page read from the right.
  it("does not print a pane under the column beside it", async () => {
    const words = Array.from({ length: 60 }, (_, i) => `<p>line-${i} ${"water ".repeat(13)}end-${i}</p>`).join("");
    const cells = Array.from({ length: 8 }, (_, i) => `<td style="min-width:100px">cell-${i}</td>`).join("");
    const { pdf } = await see(`<style>html,body{margin:0;height:100%}main{position:fixed;top:0;bottom:0;left:0;right:320px;overflow:auto}</style><main>${words}<table><tr>${cells}</tr></table></main><aside style="position:fixed;top:0;bottom:0;right:0;width:320px;background:#fd8">beside</aside>`);
    const items = (await pdfPages(pdf)).flatMap((p) => p.items);
    expect(items.map((item) => item.text).join(" ").match(/water/g)).toHaveLength(780);
    expect(Math.max(...items.filter((item) => /water|end-/.test(item.text)).map((item) => item.left + item.width))).toBeLessThan(476);
  });
  it.each([
    ["a table", `<table><tr>${Array.from({ length: 8 }, (_, i) => `<td style="min-width:120px">cell-${i}</td>`).join("")}</tr></table>`],
    ["a shut menu", `<div style="position:absolute;top:0;left:0;width:320px;height:100%;transform:translateX(-100%)">menu</div>`],
  ])("shows on the sheet every word of a page read from right to left, with %s", async (_, wide) => {
    const words = Array.from({ length: 60 }, (_, i) => `<p>line-${i} ${"water ".repeat(20)}end-${i}</p>`).join("");
    const { pdf } = await see(`<!doctype html><html dir="rtl"><style>html,body{margin:0;height:100%}main{position:fixed;inset:0;overflow:hidden auto}</style><main>${words}${wide}</main>`);
    const text = (await pdfPages(pdf)).map((p) => p.items.map((item) => item.text).join(" ")).join(" ");
    expect(text.match(/water/g)).toHaveLength(1200);
  });
  it("prints a page no smaller for a menu that is shut beside it", async () => {
    const words = `<p>${"M".repeat(40)}</p><p>water</p>`.repeat(60);
    const { pdf } = await see(`<!doctype html><style>html,body{margin:0;height:100%}main{position:fixed;inset:0;overflow:hidden auto}</style><main>${words}<div style="position:absolute;top:0;right:0;width:320px;height:100%;transform:translateX(100%)">menu</div></main>`);
    const lines = (await pdfPages(pdf)).flatMap((p) => p.items).filter((item) => /M{40}/.test(item.text));
    expect(lines).toHaveLength(60);
    expect(lines[0]!.width).toBeGreaterThan(550); // forty letters of 14 pixels
  });

  it("leaves no gap between a head and the text below it", async () => {
    const words = Array.from({ length: 60 }, (_, i) => `<p style="margin:0">line-${i} ${"water ".repeat(14)}</p>`).join("");
    const { png } = await see(`<style>html,body{margin:0;height:100%}</style><div style="position:fixed;inset:0;display:flex;flex-direction:column;justify-content:center;align-items:center;background:#fff"><header style="width:700px;height:50px;background:rgb(9,90,9)"></header><div style="width:700px;height:500px;overflow:auto;background:rgb(200,220,240)">${words}</div></div>`);
    const at = await colours(png!, Array.from({ length: 300 }, (_, y): [number, number] => [980, y]));
    const head = at.lastIndexOf("9,90,9");
    expect([head > 0, at[head + 2]]).toEqual([true, "200,220,240"]);
  });
  it("keeps what stands above the text, though the page had been scrolled past it", async () => {
    const words = Array.from({ length: 60 }, (_, i) => `<p>line-${i} ${"water ".repeat(14)}</p>`).join("");
    const { png, pdf } = await see(`<style>html,body{margin:0;height:100%}</style><div id="l" style="height:100vh;overflow:auto"><div style="height:200px;background:rgb(9,90,9)"></div><main style="height:100vh;overflow:auto;transform:translateZ(0);background:rgb(200,220,240)">${words}</main></div><script>document.querySelector("#l").scrollTop=1e4</script>`);
    expect(await colours(png!, [[900, 10], [900, 190], [900, 230]])).toEqual(["9,90,9", "9,90,9", "200,220,240"]);
    expect((await pdfPages(pdf)).flatMap((p) => p.items.map((item) => item.text)).join(" ").match(/water/g)).toHaveLength(840);
  });

  it("keeps a dialog in the middle of the window at its height", async () => {
    const { png } = await see(`<dialog style="width:600px;height:600px;padding:0;border:0;overflow:auto;background:rgb(200,220,240)">${text}</dialog><script>document.querySelector("dialog").showModal()</script>`);
    const [above, begins] = await colours(png!, [[400, 90], [400, 110]]);
    expect(above).not.toBe("200,220,240");
    expect(begins).toBe("200,220,240");
  });

  it("does not open a fixed list that hides an article which scrolls by itself", async () => {
    const result = await see(`${lines(40)}<div style="position:fixed;inset:0;background:#fff;overflow:auto">${"<p>vendor with some words about it</p>".repeat(700)}</div>`);
    expect(result.png!.equals(result.before)).toBe(true);
  });

  const vendors = `<div role="dialog" style="position:fixed;top:100px;left:240px;width:800px;height:600px;background:rgb(250,200,10)">
    <div style="height:500px;overflow:auto">${"<p>vendor with some words about it</p>".repeat(700)}</div></div>`;
  it("does not open the long list of a dialog over an article that scrolls with the window", async () => {
    const result = await see(lines(40) + vendors);
    expect(result.png!.equals(result.before)).toBe(true);
  });

  it("holds the article, not the longer list of the dialog that holds the page still", async () => {
    const result = await see(`<style>html,body{margin:0;height:100%;overflow:hidden}</style>${text}${vendors}`);
    expect(result.pngSize!.height).toBeLessThan(5000);
    expect(await colours(result.png!, [[600, 690], [600, result.pngSize!.height - 10]])).toEqual(["250,200,10", "10,200,30"]);
    expect(pagesWith(await pdfPages(result.pdf), "line-80 ")).toHaveLength(1);
  });

  const under = `<p>${"footer words here ".repeat(20)}</p>`;
  it.each([
    ["over a page a little higher than the window", `<style>html,body{height:100%}</style>${under}<div style="position:fixed;inset:0;background:#fff;overflow:auto">${text}</div>`],
    ["with a head of its own", `<style>html,body{height:100%}main{position:absolute;inset:60px 0 0;background:#fff;overflow:auto}</style>${under}
      <div style="position:fixed;inset:0"><header>head</header><main>${text}</main></div>`],
    ["beside a list in a page that does not scroll", `<style>html,body{margin:0;height:100%}p{width:300px;margin:0}main{position:fixed;inset:0 0 0 400px;overflow:auto}</style>${under}<main>${text}</main>`],
  ])("holds the whole text of an app fixed to the window: %s", async (_, markup) => {
    const result = await see(markup);
    expect(result.pngSize!.height).toBeGreaterThan(3000);
    const pages = await pdfPages(result.pdf);
    for (const word of ["line-1 ", "line-40 ", "last-line"]) expect(pagesWith(pages, word), word).toHaveLength(1);
  });

  it("does not open a list that dims a short page", async () => {
    const result = await see(`<style>html,body{height:100%}</style>${under}<div style="position:fixed;inset:0;background:rgba(0,0,0,.5);overflow:auto">${"<p>vendor with some words about it</p>".repeat(200)}</div>`);
    expect(result.png!.equals(result.before)).toBe(true);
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

  it("leaves a box of code alone that is not the page itself", async () => {
    const code = (height: string) => `<style>body{margin:0}</style><p>${"short text ".repeat(20)}</p><pre style="height:${height};overflow:auto">${"some code here\n".repeat(200)}</pre>`;
    const small = await see(code("420px"));
    expect(small.png!.equals(small.before)).toBe(true);
    expect((await see(code("700px"))).pngSize!.height).toBeGreaterThan(2000);
  });

  it("leaves a small box alone on a page that needs no scrolling", async () => {
    const result = await see(`<h1>Notes</h1><p>${"short text ".repeat(20)}</p><pre style="height:200px;overflow:auto">${"some code here\n".repeat(90)}</pre>`);
    expect(result.png!.equals(result.before)).toBe(true);
  });
});
