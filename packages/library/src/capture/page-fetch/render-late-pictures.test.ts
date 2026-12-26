import { type ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { noBrowser, realBrowser } from "./render-fixture.js";

// FR-1080 (2): pictures that a page fetches only when a reader comes to them.
describe.skipIf(noBrowser)("pictures that come late", () => {
  const { see, colours } = realBrowser();
  const picture = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="rgb(200,40,40)"/></svg>`;
  const answerAfter = (ms: number, never = -1) => {
    let asked = 0;
    return (req: { url?: string }, res: ServerResponse) => {
      asked++;
      if (req.url === `/${never}.svg`) return;
      setTimeout(() => { res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" }).end(picture); }, asked ? ms : 0);
    };
  };
  const twelve = (tag: (n: number) => string) => `<style>body{margin:0}.p{display:block;width:600px;height:400px;margin:0 0 200px}</style>`
    + Array.from({ length: 12 }, (_, n) => tag(n)).join("");
  const ways: [string, string][] = [
    ["loading=lazy", twelve((n) => `<img class="p" loading="lazy" src="/${n}.svg">`)],
    ["an address set by a script", twelve((n) => `<img class="p" data-at="/${n}.svg">`) + `<script>
      const watch = new IntersectionObserver(entries => { for (const { target, isIntersecting } of entries) if (isIntersecting) {
        watch.unobserve(target); target.src = target.dataset.at;
      } });
      for (const image of document.images) watch.observe(image);</script>`],
    ["a background set by a script, which fades in", twelve((n) => `<div class="p" data-at="/${n}.svg" style="opacity:0;transition:opacity .4s"></div>`) + `<script>
      const watch = new IntersectionObserver(entries => { for (const { target, isIntersecting } of entries) if (isIntersecting) {
        watch.unobserve(target);
        const image = new Image();
        image.onload = () => { target.style.backgroundImage = "url(" + image.src + ")"; target.style.opacity = 1; };
        image.src = target.dataset.at;
      } });
      for (const image of document.querySelectorAll(".p")) watch.observe(image);</script>`],
  ];
  const points = Array.from({ length: 12 }, (_, n) => [300, n * 600 + 200] as [number, number]);

  it.each(ways.flatMap(([way, markup]) => [300, 1000, 2000].map((ms) => ({ way, ms, markup }))))(
    "holds all twelve: $way, an answer after $ms ms", async ({ markup, ms }) => {
      const result = await see(markup, { answer: answerAfter(ms) });
      expect(await colours(result.png!, points)).toEqual(points.map(() => "200,40,40"));
      expect(result.ms).toBeLessThan(14_000);
    });

  it("waits for a picture that the page asks for again a moment after it came", async () => {
    const result = await see(`<style>body{margin:0}.p{width:600px;height:400px}</style><div style="height:900px"></div><div class="p"></div><script>
      const part = document.querySelector(".p");
      new IntersectionObserver(([entry], watch) => { if (entry.isIntersecting) {
        watch.disconnect();
        const image = new Image();
        image.onload = () => setTimeout(() => { part.style.backgroundImage = "url(/again.svg)"; }, 200);
        image.src = "/first.svg";
      } }).observe(part);</script>`, { answer: answerAfter(1000) });
    expect(await colours(result.png!, [[300, 1100]])).toEqual(["200,40,40"]);
  });

  it("is not held by a picture whose server never answers", async () => {
    const result = await see(ways[1]![1], { answer: answerAfter(300, 5) });
    const seen = await colours(result.png!, points);
    expect(seen).toEqual(points.map((_, n) => n === 5 ? "255,255,255" : "200,40,40"));
    // About 1.5 seconds of scrolling, three of waiting, and the picture and the PDF themselves.
    expect(result.ms).toBeLessThan(9_000);
  });
});
