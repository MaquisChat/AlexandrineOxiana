import { describe, expect, it } from "vitest";
import { lines, noBrowser, realBrowser } from "./render-fixture.js";

// FR-1081 (3): a page that shows a question about consent in place of the article.
describe.skipIf(noBrowser)("the note for a page that looks blocked", () => {
  const { see } = realBrowser();
  const article = `<main>${lines(60)}</main>`;
  const noted = async (markup: string) => (await see(markup)).notes.includes("looks-blocked");
  const question = `<h1>Before you continue</h1><p>${"We and our partners store information on your device. ".repeat(9)}</p>`;

  it.each([
    ["a dialog over a dimmed window", `${article}<div style="position:fixed;inset:0;background:rgba(0,0,0,.6)"><div role="dialog" style="margin:200px auto;width:500px;background:#fff">Your choice</div></div>`],
    ["the browser's own dialog", `${article}<dialog style="width:900px;height:700px">Your choice</dialog><script>document.querySelector("dialog").showModal()</script>`],
    ["a large panel inside a component", `${article}<x-ask><template shadowrootmode="open"><div style="position:fixed;inset:80px 80px;background:#fff">Your choice</div></template></x-ask>`],
    ["a frame over the whole window", `${article}<iframe srcdoc="<p>Your choice</p>" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>`],
  ])("comes when most of the first window is covered: %s", async (_, markup) => {
    expect(await noted(markup)).toBe(true);
  });

  it.each(["Accept all", "I agree", "Alle akzeptieren", "Zustimmen", "Tout accepter", "J’accepte", "Aceptar todo", "Acepto",
    "Принять все", "Согласен", "می‌پذیرم", "موافقم", "قبول الكل", "أوافق", "Tümünü kabul et", "Kabul ediyorum"])(
    "comes when a page is short and has the button %s", async (label) => {
      expect(await noted(`${question}<button><span>${label}</span></button><button>…</button>`)).toBe(true);
    });

  it.each([
    ["a narrow bar at the edge of a whole article", `${article}<div style="position:fixed;bottom:0;left:0;right:0;height:120px;background:#eee">Cookies <button>Accept all</button></div>`],
    ["a short article without such a button", `<h1>Accept the marsh</h1><p>${"A short and honest note about reeds. ".repeat(14)}</p><button>Search</button><button>Accepted papers</button>`],
    ["a short article with a hidden button", `<h1>Notes</h1><p>${"A short and honest note about reeds. ".repeat(14)}</p><button style="display:none">Accept all</button>`],
    ["an app fixed to the window that holds the text itself", `<style>body{margin:0}</style><div style="position:fixed;inset:0;overflow:auto;background:#fff">${lines(60)}</div>`],
    ["a picture fixed behind the text", `<div style="position:fixed;inset:0;background:url(data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=)"></div><h1 style="margin-top:700px;position:relative">Marsh</h1>${lines(60)}`],
    ["a panel over two fifths of the window", `${article}<div style="position:fixed;left:0;right:0;bottom:0;height:40%;background:#eee">Your choice</div>`],
    ["an article of 2,500 characters with such a button", `<h1>Notes</h1><p>${"A short and honest note about reeds. ".repeat(68)}</p><button>Accept all</button>`],
    ["an empty layer for messages", `${article}<div style="position:fixed;inset:0"></div>`],
  ])("does not come for %s", async (_, markup) => {
    expect(await noted(markup)).toBe(false);
  });
});
