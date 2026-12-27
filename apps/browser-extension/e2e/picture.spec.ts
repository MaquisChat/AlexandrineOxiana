/**
 * What "Capture this page" keeps of pages of the shapes that real sites have (FR-1079, FR-1086, FR-1087): the built
 * extension in Chromium, with a stand-in for the app and made-up pages from a server of this test's own. The picture is
 * read by its colours: every part of a page has one of its own. Unlike in the other end-to-end tests the browser draws
 * its scroll bars, as it does on Windows, on Linux and on a Mac with a mouse.
 */
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, test, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import { startStubService, type StubService } from "./stub-service.js";

const DIST = process.env.AO_E2E_EXTENSION_DIR || fileURLToPath(new URL("../dist", import.meta.url));
const SITE = "http://pages.example";
const H = 720;

type Answer = string | { type: string; body: Buffer; after?: number };
/** What the server answers, by host and path; set by each test. */
const answers = new Map<string, Answer>();
const serve = (path: string, answer: Answer, host = "pages.example") => void answers.set(host + path, answer);

let stub: StubService;
let server: http.Server;
let ctx: BrowserContext;
let reader: Page;
let profileDir: string;
let extensionId: string;
let browserSession: CDPSession;

test.beforeAll(async () => {
  stub = await startStubService();
  server = http.createServer((req, res) => {
    const answer = answers.get((req.headers.host ?? "").split(":")[0] + (req.url ?? "").split("?")[0]!);
    if (answer === undefined) return void res.writeHead(404).end();
    if (typeof answer === "string") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(answer);
    setTimeout(() => res.writeHead(200, { "content-type": answer.type, "cache-control": "no-store" }).end(answer.body), answer.after ?? 0);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  profileDir = mkdtempSync(join(tmpdir(), "ao-ext-picture-"));
  ctx = await chromium.launchPersistentContext(profileDir, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: H },
    deviceScaleFactor: 1,
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      "--enable-unsafe-extension-debugging",
      "--no-proxy-server",
      `--host-resolver-rules=MAP *.example 127.0.0.1:${(server.address() as AddressInfo).port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
    ],
  });
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  extensionId = new URL(worker.url()).host;
  browserSession = await ctx.browser()!.newBrowserCDPSession();
  reader = await ctx.newPage();

  const popupTab = await ctx.newPage();
  await popupTab.goto(`chrome-extension://${extensionId}/popup.html`);
  await popupTab.getByLabel("Port").fill(String(stub.port));
  await popupTab.getByLabel("Pairing code").fill(stub.code);
  await popupTab.getByRole("button", { name: "Pair" }).click();
  await expect(popupTab.getByText("Paired with the desktop app")).toBeVisible();
  await popupTab.close();
});

test.afterAll(async () => {
  await ctx?.close();
  await stub?.close();
  server?.closeAllConnections();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  if (profileDir) rmSync(profileDir, { recursive: true, force: true });
});

type TargetInfo = { targetId: string; type: string; url: string };
const targets = async () => ((await browserSession.send("Target.getTargets", { filter: [{}] })) as { targetInfos: TargetInfo[] }).targetInfos;

/** Evaluates `expression` in a target the test is not attached to (the toolbar popup). */
async function evaluateIn(targetId: string, expression: string): Promise<unknown> {
  const { sessionId } = (await browserSession.send("Target.attachToTarget", { targetId, flatten: false })) as { sessionId: string };
  try {
    return await new Promise((resolve) => {
      const onMessage = (m: { sessionId: string; message: string }) => {
        const msg = JSON.parse(m.message) as { id?: number; result?: { result?: { value?: unknown } } };
        if (m.sessionId !== sessionId || msg.id !== 1) return;
        browserSession.off("Target.receivedMessageFromTarget", onMessage);
        resolve(msg.result?.result?.value);
      };
      browserSession.on("Target.receivedMessageFromTarget", onMessage);
      void browserSession.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }) });
    });
  } finally {
    await browserSession.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }
}

const button = `[...document.querySelectorAll("button")].find((b) => b.textContent === "Capture this page")`;

/** Opens the popup on the tab that shows `url` and presses "Capture this page"; what is returned reads the popup's reply. */
async function press(url: string): Promise<() => Promise<unknown>> {
  const before = new Set((await targets()).map((t) => t.targetId));
  const tab = (await targets()).find((t) => t.type === "tab" && t.url === url);
  expect(tab, `a tab showing ${url}`).toBeDefined();
  await browserSession.send("Extensions.triggerAction", { id: extensionId, targetId: tab!.targetId });
  let popup: TargetInfo | undefined;
  await expect.poll(async () => (popup = (await targets()).find((t) => !before.has(t.targetId) && t.type === "page" && t.url === `chrome-extension://${extensionId}/popup.html`))).toBeDefined();
  await expect.poll(() => evaluateIn(popup!.targetId, `(() => { const b = ${button}; return !!b && !b.disabled; })()`), { timeout: 15_000 }).toBe(true);
  await evaluateIn(popup!.targetId, `${button}.click()`);
  return () => evaluateIn(popup!.targetId, `document.querySelector('[role="status"], [role="alert"]')?.textContent ?? ""`);
}

async function open(url: string): Promise<Page> {
  const page = await ctx.newPage();
  await page.goto(url);
  // Every style attribute as the browser itself writes it, so that a page can be compared with itself, letter by letter.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>("[style]")) el.style.cssText = `${el.style.cssText}`;
  });
  await page.bringToFront();
  return page;
}

interface Sent {
  url: string;
  html: string;
  screenshotPng: string;
}

/** Captures the page shown at `url`; what the app received, once the popup says that it is saved. */
async function capture(url: string): Promise<Sent> {
  const count = stub.captures.length;
  const reply = await press(url);
  await expect.poll(reply, { timeout: 60_000 }).toBe("Captured: saved to your library.");
  expect(stub.captures.length).toBe(count + 1);
  return stub.captures.at(-1)!.body as Sent;
}

/** One colour down a column of the picture: "r,g,b" ("none" where nothing was drawn) from row to row. */
interface Stripe {
  colour: string;
  from: number;
  to: number;
}

/** The picture's size and its columns at `xs`, each as stripes of one colour. */
async function read(sent: Sent, ...xs: number[]): Promise<{ width: number; height: number; columns: Stripe[][] }> {
  return reader.evaluate(
    async ({ png, xs }) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!;
      g.drawImage(bmp, 0, 0);
      const columns = xs.map((x) => {
        const { data } = g.getImageData(x, 0, 1, bmp.height);
        const out: Array<{ colour: string; from: number; to: number }> = [];
        for (let y = 0; y < bmp.height; y++) {
          const colour = data[4 * y + 3] === 0 ? "none" : `${data[4 * y]},${data[4 * y + 1]},${data[4 * y + 2]}`;
          if (out.at(-1)?.colour === colour) out.at(-1)!.to = y + 1;
          else out.push({ colour, from: y, to: y + 1 });
        }
        return out;
      });
      return { width: bmp.width, height: bmp.height, columns };
    },
    { png: sent.screenshotPng, xs },
  );
}

/** Where `colour` stands in a column. */
const at = (column: Stripe[], colour: string) => column.filter((s) => s.colour === colour).map((s) => [s.from, s.to]);
const everything = (page: Page) => page.evaluate(() => document.documentElement.outerHTML);
const words = (n: number) => `<p>${"Notes on tide levels and the light over the estuary. ".repeat(n)}</p>`;

const day = (i: number) => `rgb(${i},100,200)`;
const days = Array.from({ length: 7 }, (_, i) => `<section style="height:500px"><h2${i === 3 ? ` style="top: 0px; position: sticky !important; background: ${day(i)}"` : ` style="background:${day(i)}"`}>Day</h2></section>`).join("");
const STICKY = `<!doctype html><title>Days</title><style>
    body{margin:0;background:#fff} h2{position:sticky;top:0;height:40px;margin:0;transition:all .4s}
    th{text-align:left;position:sticky;top:0;height:30px;padding:0;background:rgb(9,9,200)} td{height:900px;padding:0} table{border-spacing:0;width:100%}
    #bar{position:fixed;left:0;top:50px;width:100%;height:20px;background:rgb(200,9,9)}
    #part{position:relative;height:100px;transform:translate(0)} #part div{position:fixed;top:10px;left:0;width:100%;height:20px;background:rgb(9,200,9)}
    #small{height:200px;overflow:auto;background:#fff} #small div{position:sticky;top:0;height:20px;background:rgb(200,200,9)} #small p{height:900px;margin:0}
  </style><div id="bar"></div>${days}<table><tr><th>Head</th></tr><tr><td></td></tr></table><div id="part"><div></div></div>
  <div id="small"><div></div><p></p></div><x-days></x-days>
  <script>document.querySelector("x-days").attachShadow({mode:"open"}).innerHTML='<div style="height:900px"><b style="display:block;position:sticky;top:0;height:25px;background:rgb(200,9,200)"></b></div>';</script>`;

test("sticky headings and table heads appear once, at their own place; bars fixed to the window once, at the top (FR-1086)", async () => {
  serve("/sticky", STICKY);
  const page = await open(`${SITE}/sticky`);
  await page.evaluate(() => {
    document.querySelector("#small")!.scrollTop = 150;
    window.scrollTo(0, 333);
  });
  const before = await everything(page);
  const { height, columns } = await read(await capture(`${SITE}/sticky`), 640);
  const column = columns[0]!;
  expect(height).toBe(3500 + 930 + 100 + 200 + 900);
  for (let i = 0; i < 7; i++) expect(at(column, `${i},100,200`), `day ${i + 1}`).toEqual(i === 0 ? [[0, 40]] : [[500 * i, 500 * i + 40]]);
  expect(at(column, "200,9,9")).toEqual([[50, 70]]);
  expect(at(column, "9,9,200")).toEqual([[3500, 3530]]);
  expect(at(column, "9,200,9")).toEqual([[4440, 4460]]); // fixed to its own part of the page, not to the window
  expect(at(column, "200,200,9")).toEqual([[4530, 4550]]); // sticks to the small box, which stays scrolled as it was
  expect(at(column, "200,9,200")).toEqual([[4730, 4755]]);
  expect(await everything(page)).toBe(before);
  expect(await page.evaluate(() => [window.scrollY, document.querySelector("#small")!.scrollTop])).toEqual([333, 150]);
  await page.close();
});

test("a capture that stops in the middle leaves the page as it was", async () => {
  serve("/sticky", STICKY);
  const page = await open(`${SITE}/sticky`);
  const before = await everything(page);
  const count = stub.captures.length;
  await press(`${SITE}/sticky`);
  await page.waitForFunction(() => window.scrollY > 700, undefined, { polling: 20 });
  expect(await everything(page)).not.toBe(before);
  await reader.bringToFront();
  await expect.poll(() => everything(page), { timeout: 15_000 }).toBe(before);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(stub.captures.length).toBe(count);
  await page.close();
});

test("a tab that shows a PDF or a picture by itself is not saved as a web page (FR-1087)", async () => {
  const pdf = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`;
  serve("/article.pdf", { type: "application/pdf", body: Buffer.from(pdf) });
  serve("/photo.svg", { type: "image/svg+xml", body: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="50" height="50"/></svg>`) });
  const count = stub.captures.length;
  for (const path of ["/article.pdf", "/photo.svg"]) {
    const page = await open(SITE + path);
    const reply = await press(SITE + path);
    await expect.poll(reply, { timeout: 30_000 }).toBe("This page cannot be captured from here. Open the extension on the page itself and try again.");
    await page.close();
  }
  expect(stub.captures.length).toBe(count);
});

const END = `<p id="end" style="height:40px;margin:0;background:rgb(10,200,30)">The last line</p>`;
const LONG_TEXT = Array.from({ length: 12 }, (_, i) => `<h3 style="position:sticky;top:0;margin:0;height:30px;background:rgb(${i},50,150)">Part</h3>${words(40)}`).join("") + END;

for (const [name, path, markup] of [
  ["an app of rows and columns, its lists beside the text", "/box-app", `<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff} #app{display:flex;flex-direction:column;height:100vh}
    #row{display:flex;flex:1 1 0;min-height:0} nav{width:200px;overflow:auto} main{flex:1;overflow-y:auto;scroll-behavior:smooth}</style>
    <div id="app"><header style="height:60px">head</header><div id="row"><nav>${"<p>entry</p>".repeat(60)}</nav><main>
    <textarea id="typed" style="height:60px"></textarea><details id="opened"><summary>more</summary>opened words</details>${LONG_TEXT}</main></div></div>`],
  ["an app that is itself fixed to the window", "/box-fixed", `<style>body{margin:0;background:#fff} #app{position:fixed;inset:0;overflow:hidden} main{position:absolute;inset:50px 0 0;overflow-y:scroll;transition:all .5s}</style>
    <div id="app"><header>head</header><main style="top: 50px; inset-inline: 0 !important">${LONG_TEXT}</main></div>`],
  ["a grid within a component", "/box-grid", `<style>html,body{margin:0;height:100%;background:#fff}</style><x-app style="display:block;height:100%"><template shadowrootmode="open">
    <style>div{display:grid;grid-template-rows:60px calc(100vh - 60px);height:100vh;overflow:hidden}main{overflow:auto}</style><div><header>head</header><main><slot></slot></main></div></template>${LONG_TEXT}</x-app>`],
  ["html and body held still by an open dialog", "/held", `<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff} dialog{border:0;outline:0;padding:0;width:300px;height:100px;background:rgb(200,20,20)}</style>${LONG_TEXT}
    <dialog></dialog><script>document.querySelector("dialog").showModal()</script>`],
  ["a body that a dialog fixed where the reader was", "/held-fixed", `<style>body{margin:0;background:#fff}</style><body style="position: fixed; top: -900px; width: 100%; overflow: hidden">${LONG_TEXT}`],
  ["a wrapper that a dialog fixed where the reader was", "/held-wrapper", `<style>body{margin:0;background:#fff}</style><div style="position: fixed; top: -900px; left: 0px; width: 100%">${LONG_TEXT}</div><div style="position: fixed; inset: 200px 900px 200px 50px; background: rgb(250, 200, 200)">dialog</div>`],
  ...(
    [
      ["transform", "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%)"],
      ["translate", "position:fixed;top:50%;left:50%;translate:-50% calc(-50% + 10px)"],
      ["relative", "position:relative;top:50%;margin:auto;transform:translateY(-50%)"],
      ["enlarged", "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%) scale(1.25)"],
    ] as const
  ).map(([how, css]) => [`a window in the page, centred by its own height (${how})`, `/centred-${how}`, `<style>html,body{height:100%;margin:0;background:#fff} main{${css};width:900px;max-height:80vh;overflow:auto}</style><main>${LONG_TEXT}</main>`] as const),
] as const) {
  test(`the picture holds the whole text of ${name}, and the page is put back (FR-1079)`, async () => {
    serve(path, `<!doctype html><title>Box</title>${markup}`);
    const page = await open(SITE + path);
    const state = () =>
      page.evaluate(() => ({
        html: document.documentElement.outerHTML,
        typed: document.querySelector<HTMLTextAreaElement>("#typed")?.value,
        window: window.scrollY,
        boxes: [...document.querySelectorAll("*"), ...(document.querySelector("x-app")?.shadowRoot?.querySelectorAll("*") ?? [])].map((el) => el.scrollTop),
        heights: [...document.querySelectorAll("*")].map((el) => el.getBoundingClientRect().height),
      }));
    await page.evaluate(() => {
      const main = document.querySelector("main") ?? document.querySelector("x-app")?.shadowRoot?.querySelector("main");
      main?.scrollTo({ top: 987, behavior: "instant" });
      const typed = document.querySelector<HTMLTextAreaElement>("#typed");
      if (typed) typed.value = "a note that was typed";
      document.querySelector("#opened")?.toggleAttribute("open", true);
      document.querySelector("nav")?.scrollTo(0, 300);
    });
    const before = await state();
    const { height, columns } = await read(await capture(SITE + path), 1000, 640);
    expect(height).toBeGreaterThan(2500);
    const end = at(columns[0]!, "10,200,30");
    expect(end).toHaveLength(1);
    expect(Math.abs(end[0]![1]! - end[0]![0]! - (path === "/centred-enlarged" ? 50 : 40))).toBeLessThanOrEqual(path === "/centred-enlarged" ? 1 : 0);
    expect(end[0]![1]).toBeGreaterThan(height - 100); // the last line stands at the picture's end
    // The open dialog and its shade stand over the first screen, once.
    if (path === "/held") expect(at(columns[1]!, "200,20,20").map(([a, b]) => b! - a!)).toEqual([100]);
    for (let i = path === "/held" ? 4 : 0; i < 12; i++) expect(at(columns[0]!, `${i},50,150`), `part ${i + 1}`).toHaveLength(1);
    expect(at(columns[0]!, "none")).toEqual([]);
    expect(await state()).toEqual(before);
    await page.close();
  });
}

test("what a page undoes itself during the picture stays undone: a body released by its dialog (FR-1079)", async () => {
  serve("/released", `<!doctype html><title>Released</title><style>body{margin:0;background:#fff}</style><body style="position: fixed; top: -900px; width: 100%; overflow: hidden">${LONG_TEXT}`);
  const page = await open(`${SITE}/released`);
  const count = stub.captures.length;
  const reply = await press(`${SITE}/released`);
  await page.waitForFunction(() => window.scrollY > 500, undefined, { polling: 20 });
  await page.evaluate(() => {
    for (const name of ["position", "top", "width", "overflow"]) document.body.style.removeProperty(name);
  });
  await expect.poll(reply, { timeout: 60_000 }).toBe("Captured: saved to your library.");
  expect(stub.captures.length).toBe(count + 1);
  expect(await page.evaluate(() => [document.body.style.cssText, getComputedStyle(document.body).position])).toEqual(["", "static"]);
  await page.close();
});

const MESSAGES = Array.from({ length: 60 }, (_, i) => `<p style="background:rgb(${i},77,77)">Message ${i}</p>`);
const MARK = `<div id="s" style="height:10px"></div>`;
for (const [name, path, markup, top, where] of [
  ["nothing above them", "/chat", MARK + MESSAGES.join(""), 10, "afterend"],
  ["a sticky day heading above them", "/chat-day", `<h2>Monday</h2>${MARK}${MESSAGES.join("")}`, 50, "afterend"],
  ["a line above them that says so", "/chat-line", `<p>Loading earlier messages</p>${MARK}${MESSAGES.join("")}`, 60, "afterend"],
  ["the newest first in the document, shown from the bottom up", "/chat-reverse", [...MESSAGES].reverse().join("") + MARK, 10, "beforebegin"],
] as const) test(`a chat that loads earlier messages at its top: the text is in the picture, and the reader stays at the same message: ${name} (FR-1079)`, async () => {
  serve(
    path,
    `<!doctype html><title>Chat</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px;flex:none}h2{margin:0;height:40px;position:sticky;top:0;background:#fff}${path === "/chat-reverse" ? "#c{display:flex;flex-direction:column-reverse}#s{flex:none}" : ""}</style><div id="c">${markup}</div>
    <script>const c=document.querySelector("#c"),s=document.querySelector("#s");c.scrollTop=${path === "/chat-reverse" ? H - 1510 : 1500};let k=0;
    new IntersectionObserver(()=>{(function more(){const r=s.getBoundingClientRect();if(r.bottom<0||c.scrollTop>300||k>=1000)return;for(let i=0;i<10;i++)s.insertAdjacentHTML("${where}",'<p class="old">Earlier '+k+++'</p>');setTimeout(more,200)})()}).observe(s)</script>`,
  );
  const page = await open(`${SITE}${path}`);
  await page.waitForTimeout(300);
  const seen = () => page.evaluate(() => { const el = document.elementFromPoint(300, 300)!; return [el.textContent, Math.round(el.getBoundingClientRect().top), document.querySelector("#c")!.getAttribute("style")]; });
  const before = await seen();
  const { height, columns } = await read(await capture(`${SITE}${path}`), 640);
  expect(await page.evaluate(() => document.querySelectorAll(".old").length)).toBeGreaterThan(0); // it did load some
  expect(await seen()).toEqual(before);
  // The earlier ones stand in the picture too, which is longer by them: every message that stood there is in it, in order.
  expect(height).toBeGreaterThan(3000 + top);
  const last = Array.from({ length: 60 }, (_, i) => at(columns[0]!, `${i},77,77`).at(-1));
  expect(last).toEqual(last.map((_, i) => [height - 50 * (60 - i), height - 50 * (59 - i)]));
  await page.close();
});

/** 60 messages in a box, and a loader that puts more above them for as long as the box shows its mark. */
const ADD = (size: number, wait: number, add: string) => `let k=0;const lines=()=>Array.from({length:${size}},()=>'<p class="old">Earlier '+k+++'</p>').join("");
  const o=new IntersectionObserver(([e])=>{if(!e.isIntersecting||k>=3000)return;o.disconnect();setTimeout(()=>{${add};o.observe(s)},${wait})},{root:c});o.observe(s);c.scrollTop=9999`;
const FIND = `const c=document.querySelector("#c"),s=document.querySelector("#s");`;
const AFTER = `s.insertAdjacentHTML("afterend",lines())`;
for (const [name, path, content, script] of [
  ["slowly", "/endless", MARK + MESSAGES.join(""), FIND + ADD(10, 500, AFTER)],
  ["fast", "/endless-fast", MARK + MESSAGES.join(""), FIND + ADD(30, 250, AFTER)],
  ["one by one", "/endless-single", MARK + MESSAGES.join(""), FIND + ADD(1, 30, AFTER)],
  ["under a line that says so", "/endless-line", `<p>Loading earlier messages</p>${MARK}${MESSAGES.join("")}`, FIND + ADD(10, 500, AFTER)],
  ["into a part of their own", "/endless-part", `${MARK}<div id="h"></div>${MESSAGES.join("")}`, FIND + ADD(10, 500, `document.querySelector("#h").insertAdjacentHTML("afterbegin",lines())`)],
  ["into a part that comes with them", "/endless-new", MARK + MESSAGES.join(""), FIND + ADD(10, 500, `document.querySelector("#h")||s.insertAdjacentHTML("afterend",'<div id="h"></div>');document.querySelector("#h").insertAdjacentHTML("afterbegin",lines())`)],
  ["in a component", "/endless-component", `<x-list></x-list>`, `const c=document.querySelector("#c"),r=document.querySelector("x-list").attachShadow({mode:"open"});r.innerHTML=\`<style>p{margin:0;height:50px}</style>${MARK}${MESSAGES.join("")}\`;const s=r.querySelector("#s");` + ADD(10, 500, AFTER)],
  ["and scrolls to it", "/endless-scrolls", MARK + MESSAGES.join(""), FIND + ADD(10, 500, `const f=s.nextElementSibling;${AFTER};setTimeout(()=>f.scrollIntoView(),30)`)],
  ["under labels that stay where they are", "/endless-labels", `<style>#c{position:relative}b{position:absolute;right:0;font-size:60px}</style>${Array.from({ length: 150 }, (_, i) => `<b style="top:${i * 20}px">New</b>`).join("")}${MARK}${MESSAGES.join("")}`, FIND + ADD(10, 500, AFTER)],
  ["in a box that keeps its own place", "/endless-anchor", `<style>#c{overflow-anchor:none}</style>${MARK}${MESSAGES.join("")}`, FIND + ADD(10, 500, AFTER)],
] as const)
  test(`a chat that never stops loading earlier messages while its top is in view, ${name}: every message that stood there is in the picture (FR-1079)`, async () => {
    serve(path, `<!doctype html><title>Chat</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px}</style><div id="c">${content}</div><script>${script}</script>`);
    const page = await open(`${SITE}${path}`);
    const { height, columns } = await read(await capture(`${SITE}${path}`), 640);
    expect(height).toBeLessThan(15_000);
    // One that is loaded as the first frame is taken can bring some of them into the picture twice; none is missing.
    expect(Array.from({ length: 60 }, (_, i) => i).filter((i) => !at(columns[0]!, `${i},77,77`).length)).toEqual([]);
    expect(at(columns[0]!, "59,77,77").at(-1)).toEqual([height - 50, height]);
    await page.close();
  });

test("text at the top of a box that the page replaces again and again takes nothing out of the picture (FR-1079)", async () => {
  serve(
    "/rotating",
    `<!doctype html><title>Rotating</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px}</style><div id="c"><div id="q" style="height:300px">A saying</div>${Array.from({ length: 100 }, (_, i) => `<p style="background:rgb(${i},66,66)">Row ${i}</p>`).join("")}</div>
    <script>let n=0;setInterval(()=>{const d=document.createElement("div");d.id="q";d.style.height="300px";d.textContent="Another saying "+n++;document.querySelector("#q").replaceWith(d)},300)</script>`,
  );
  const page = await open(`${SITE}/rotating`);
  const { height, columns } = await read(await capture(`${SITE}/rotating`), 640);
  expect(height).toBe(5300);
  expect(Array.from({ length: 100 }, (_, i) => at(columns[0]!, `${i},66,66`))).toEqual(Array.from({ length: 100 }, (_, i) => [[300 + 50 * i, 350 + 50 * i]]));
  await page.close();
});

/** A list of links at the left, first in the document, and 97 rows of text beside it. */
const LINKS = Array.from({ length: 110 }, (_, i) => `<div style="height:40px">Link ${i}</div>`).join("");
const TEXT_ROWS = (n: number) => Array.from({ length: n }, (_, i) => `<p style="background:rgb(${i},66,66)">Row ${i} of the text</p>`).join("");
for (const [name, path, side, script] of [
  ["gets an entry at its top again and again", "/side-feed", `<div id="f"></div>${LINKS}`, `let n=0;setInterval(()=>document.querySelector("#f").insertAdjacentHTML("afterbegin",'<div style="height:40px">Entry '+n+++'</div>'),300)`],
  ["gets a part filled in late", "/side-late", `<div id="f"></div>${LINKS}`, `addEventListener("scroll",()=>setTimeout(()=>{document.querySelector("#f").innerHTML='<div style="height:300px">Weather today</div>'},900),{once:true})`],
  ["opens the part that is in view", "/side-parts", Array.from({ length: 10 }, (_, i) => `<div style="height:40px">Part ${i}</div><div class="s" hidden><div style="height:240px">More</div></div>`).join("") + LINKS, `const P=[...document.querySelectorAll("p")],N=[...document.querySelectorAll(".s")];addEventListener("scroll",()=>{const i=Math.min(9,Math.floor(P.findIndex(p=>p.getBoundingClientRect().bottom>300)/10));N.forEach((n,j)=>n.hidden=i!==j)})`],
] as const)
  test(`a list beside the text that ${name}: the text is in the picture once, from the first row to the last (FR-1079)`, async () => {
    serve(path, `<!doctype html><title>Side</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto;display:flex;align-items:flex-start}p{margin:0;height:50px}</style><div id="c"><aside style="width:260px">${side}</aside><main style="flex:1">${TEXT_ROWS(97)}</main></div><script>${script}</script>`);
    const page = await open(`${SITE}${path}`);
    const { columns } = await read(await capture(`${SITE}${path}`), 1000);
    expect(Array.from({ length: 97 }, (_, i) => at(columns[0]!, `${i},66,66`))).toEqual(Array.from({ length: 97 }, (_, i) => [[50 * i, 50 * i + 50]]));
    await page.close();
  });

for (const [name, path, rows] of [["a long text", "/head-long", 97], ["a short one", "/head-short", 28]] as const)
  test(`a heading fixed to the window over the text does not count as the text: ${name} (FR-1079)`, async () => {
    serve(path, `<!doctype html><title>Head</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;box-sizing:border-box;overflow-y:auto;padding-top:50px}p{margin:0;height:50px}header{position:fixed;top:0;left:0;right:0;height:50px;background:#ddd}h1{margin:0;font-size:20px}</style><header><h1>Course: the tides</h1><div>Week four of twelve</div></header><div id="c">${TEXT_ROWS(rows)}</div>`);
    const page = await open(`${SITE}${path}`);
    const { height, columns } = await read(await capture(`${SITE}${path}`), 1000);
    expect(height).toBe(50 * rows + 50);
    expect(Array.from({ length: rows }, (_, i) => at(columns[0]!, `${i},66,66`))).toEqual(Array.from({ length: rows }, (_, i) => [[50 * i + 50, 50 * i + 100]]));
    await page.close();
  });

for (const [name, path, part, more] of [
  ["a headline that slides", "/slides", `<div id="h" style="height:50px;width:100%">The headline of the day</div>`, `let up=0;setInterval(()=>{up=up?0:30;document.querySelector("#h").style.transform="translateY("+up+"px)"},170)`],
  ["a log that goes on in a small box", "/log", `<div id="l" style="height:50px;overflow-y:auto">${"<div>A line of the log</div>".repeat(60)}</div>`, `const l=document.querySelector("#l");l.scrollTop=9999;setInterval(()=>{l.insertAdjacentHTML("beforeend","<div>Another line</div>");l.scrollTop=9999},150)`],
] as const)
  test(`${name} in the text moves nothing in the picture (FR-1079)`, async () => {
    // It stands at the top of the second frame.
    serve(path, `<!doctype html><title>Moves</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px}</style><div id="c">${TEXT_ROWS(15)}${part}${TEXT_ROWS(75).replaceAll(",66,66", ",99,99")}</div><script>${more}</script>`);
    const page = await open(`${SITE}${path}`);
    const { height, columns } = await read(await capture(`${SITE}${path}`), 1000);
    expect(height).toBe(91 * 50);
    expect(Array.from({ length: 74 }, (_, i) => at(columns[0]!, `${i + 1},99,99`))).toEqual(Array.from({ length: 74 }, (_, i) => [[850 + 50 * i, 900 + 50 * i]]));
    await page.close();
  });

test("pictures in the text that arrive when they have been passed already: no row is missing or stands twice (FR-1079)", async () => {
  for (let i = 0; i < 9; i++) serve(`/late-text-${i}.svg`, { type: "image/svg+xml", body: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>`), after: 3000 });
  serve(
    "/late-in-text",
    `<!doctype html><title>Late</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px}img{display:block}</style><div id="c">${Array.from({ length: 9 }, (_, i) => `<div>${Array.from({ length: 10 }, (_, j) => `<p style="background:rgb(${10 * i + j},66,66)">Row</p>`).join("")}</div><img data-i="${i}">`).join("")}</div>
    <script>const o=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){o.unobserve(e.target);e.target.src="/late-text-"+e.target.dataset.i+".svg"}}));document.querySelectorAll("img").forEach(t=>o.observe(t))</script>`,
  );
  const page = await open(`${SITE}/late-in-text`);
  const { columns } = await read(await capture(`${SITE}/late-in-text`), 1000);
  expect(Array.from({ length: 90 }, (_, i) => at(columns[0]!, `${i},66,66`).reduce((sum, [from, to]) => sum + to! - from!, 0)).filter((height) => height !== 50)).toEqual([]);
  await page.close();
});

test("pictures without a size that all arrive in one moment, above the window and in it: no row is missing (FR-1079)", async () => {
  const svg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>')}`;
  serve(
    // The third part begins at row 29, the last one before a picture.
    "/late-together",
    `<!doctype html><title>Late</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px}img{display:block}</style><div id="c">${Array.from({ length: 16 }, (_, i) => `${Array.from({ length: 6 }, (_, j) => `<p style="background:rgb(${6 * i + j},66,66)">Row</p>`).join("")}<img>`).join("")}</div>
    <script>let done=false;addEventListener("scroll",()=>{if(scrollY<1400||done)return;done=true;setTimeout(()=>document.querySelectorAll("img").forEach(i=>{i.src="${svg}"}),30)})</script>`,
  );
  const page = await open(`${SITE}/late-together`);
  const { columns } = await read(await capture(`${SITE}/late-together`), 1000);
  expect(Array.from({ length: 96 }, (_, i) => at(columns[0]!, `${i},66,66`).reduce((sum, [from, to]) => sum + to! - from!, 0)).filter((height) => height !== 50)).toEqual([]);
  await page.close();
});

test("a message that comes during the picture, to which the chat scrolls: every message that stood there is in the picture once (FR-1079)", async () => {
  serve(
    "/live-end",
    `<!doctype html><title>Chat</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px}</style><div id="c">${TEXT_ROWS(60)}<div id="e"></div></div>
    <script>const c=document.querySelector("#c"),e=document.querySelector("#e");c.scrollTop=9999;addEventListener("scroll",()=>{e.insertAdjacentHTML("beforebegin","<p>New message</p>");setTimeout(()=>e.scrollIntoView(),40)},{once:true})</script>`,
  );
  const page = await open(`${SITE}/live-end`);
  const { columns } = await read(await capture(`${SITE}/live-end`), 640);
  expect(Array.from({ length: 60 }, (_, i) => at(columns[0]!, `${i},66,66`))).toEqual(Array.from({ length: 60 }, (_, i) => [[50 * i, 50 * i + 50]]));
  await page.close();
});

test("a list that uses the same elements for other rows as the reader goes on: no row is missing, and the reader stands at the same place again (FR-1079)", async () => {
  serve(
    "/rows-reused",
    `<!doctype html><title>Rows</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto;overflow-anchor:none}p{margin:0;height:50px}</style><div id="c"><div id="a"></div><div id="w"></div><div id="b"></div></div>
    <script>const c=document.querySelector("#c"),A=document.querySelector("#a"),B=document.querySelector("#b"),W=document.querySelector("#w"),N=100;
    function draw(){const top=c.scrollTop+scrollY,x=Math.max(0,Math.floor(top/50)-4),y=Math.min(N,Math.ceil((top+innerHeight)/50)+4);A.style.height=50*x+"px";B.style.height=50*(N-y)+"px";
    while(W.children.length<y-x)W.append(document.createElement("p"));while(W.children.length>y-x)W.lastChild.remove();[...W.children].forEach((p,i)=>{p.style.background="rgb("+(x+i)+",66,66)";p.textContent="Row "+(x+i)})}
    document.addEventListener("scroll",()=>requestAnimationFrame(draw),true);draw();new ResizeObserver(draw).observe(c);c.scrollTop=1500</script>`,
  );
  const page = await open(`${SITE}/rows-reused`);
  await page.waitForTimeout(200);
  const { columns } = await read(await capture(`${SITE}/rows-reused`), 640);
  expect(Array.from({ length: 100 }, (_, i) => at(columns[0]!, `${i},66,66`))).toEqual(Array.from({ length: 100 }, (_, i) => [[50 * i, 50 * i + 50]]));
  expect(await page.evaluate(() => document.querySelector("#c")!.scrollTop)).toBe(1500);
  await page.close();
});

test("a list that draws only the rows near the reader, with a line below it in the same part: no row is missing (FR-1079)", async () => {
  serve(
    "/rows-line",
    `<!doctype html><title>Rows</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px}</style><div id="c"><div id="a"></div><div id="b"></div><p id="e">End of the list</p></div>
    <script>const c=document.querySelector("#c"),A=document.querySelector("#a"),B=document.querySelector("#b"),N=60;
    function draw(){const top=c.scrollTop+scrollY,view=innerHeight,x=Math.max(0,Math.floor(top/50)-3),y=Math.min(N,Math.ceil((top+view)/50)+3);
    c.querySelectorAll(".r").forEach(e=>e.remove());A.style.height=x*50+"px";B.style.height=(N-y)*50+"px";
    A.insertAdjacentHTML("afterend",Array.from({length:y-x},(_,i)=>'<p class="r" style="background:rgb('+(x+i)+',66,66)">Row '+(x+i)+'</p>').join(""))}
    c.addEventListener("scroll",draw);addEventListener("scroll",draw);new ResizeObserver(draw).observe(c);c.scrollTop=900</script>`,
  );
  const page = await open(`${SITE}/rows-line`);
  await page.waitForTimeout(200);
  const { height, columns } = await read(await capture(`${SITE}/rows-line`), 640);
  expect(height).toBe(3050);
  expect(Array.from({ length: 60 }, (_, i) => at(columns[0]!, `${i},66,66`).length)).toEqual(Array(60).fill(1));
  await page.close();
});

test("text that nobody sees does not count for how far a chat was pushed down (FR-1079)", async () => {
  serve(
    "/chat-menu",
    `<!doctype html><title>Chat</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:50px}nav{position:absolute;top:0;visibility:hidden;width:200px;height:20px;overflow:hidden}</style><nav>${"menu ".repeat(400)}</nav><div id="c">${MARK}${MESSAGES.join("")}</div>
    <script>const c=document.querySelector("#c"),s=document.querySelector("#s");c.scrollTop=9999;
    const o=new IntersectionObserver(([e])=>{if(!e.isIntersecting)return;o.disconnect();for(let i=0;i<20;i++)s.insertAdjacentHTML("afterend",'<p>Earlier</p>')});o.observe(s)</script>`,
  );
  const page = await open(`${SITE}/chat-menu`);
  const { height, columns } = await read(await capture(`${SITE}/chat-menu`), 640);
  expect(height).toBe(4010);
  expect(at(columns[0]!, "59,77,77")).toEqual([[3960, 4010]]);
  await page.close();
});

test("a page that scrolls as a whole and puts new entries at its top while it is scrolled is not followed (FR-1086)", async () => {
  serve(
    "/live",
    `<!doctype html><title>Live</title><style>body{margin:0;background:#fff}p{margin:0;height:50px}</style><main>${MESSAGES.join("")}</main>
    <script>const m=document.querySelector("main");addEventListener("scroll",()=>m.insertAdjacentHTML("afterbegin",'<p>New entry</p>'.repeat(4)))</script>`,
  );
  const page = await open(`${SITE}/live`);
  expect((await read(await capture(`${SITE}/live`), 640)).height).toBe(3000);
  await page.close();
});

test("text that the page puts in the place of another part of its text stays in the picture (FR-1079)", async () => {
  serve(
    "/replaced",
    `<!doctype html><title>Replaced</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}main{height:100vh;overflow-y:auto}</style><main>${Array.from({ length: 6 }, (_, i) => `${words(20)}<div class="later" data-i="${i}" style="height:300px"></div>`).join("")}${words(20)}</main>
    <script>const o=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){o.unobserve(e.target);e.target.insertAdjacentHTML("afterend",'<section style="height:310px;background:rgb('+e.target.dataset.i+',90,90)">Section</section>');e.target.remove()}});document.querySelectorAll(".later").forEach(d=>o.observe(d))</script>`,
  );
  const page = await open(`${SITE}/replaced`);
  const { columns } = await read(await capture(`${SITE}/replaced`), 1000);
  for (let i = 0; i < 6; i++) expect(at(columns[0]!, `${i},90,90`).map(([a, b]) => b! - a!), `section ${i}`).toEqual([310]);
  await page.close();
});

test("a section that takes the place of its placeholder, which stood first in it, is in the picture (FR-1079)", async () => {
  serve(
    "/sections",
    `<!doctype html><title>Sections</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}main{height:100vh;overflow-y:auto}p{margin:0;height:200px}</style><main>${words(30)}${Array.from({ length: 6 }, (_, i) => `<section><div class="later" data-i="${i}" style="height:300px"></div><p>Its last words</p></section>`).join("")}</main>
    <script>const o=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){o.unobserve(e.target);const d=document.createElement("div");d.style="height:310px;background:rgb("+e.target.dataset.i+",90,90)";d.textContent="Section";e.target.replaceWith(d)}});document.querySelectorAll(".later").forEach(d=>o.observe(d))</script>`,
  );
  const page = await open(`${SITE}/sections`);
  const { columns } = await read(await capture(`${SITE}/sections`), 1000);
  for (let i = 0; i < 6; i++) expect(at(columns[0]!, `${i},90,90`).map(([a, b]) => b! - a!), `section ${i}`).toEqual([310]);
  await page.close();
});

for (const real of [50, 60]) test(`a list that draws only the rows near the reader: its picture begins with the first row and has no gap, rows guessed 50 px high and ${real} px high (FR-1079)`, async () => {
  serve(
    `/rows-${real}`,
    `<!doctype html><title>Rows</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#c{height:100vh;overflow-y:auto}p{margin:0;height:${real}px}</style><div id="c"><div id="l"></div></div>
    <script>const c=document.querySelector("#c"),l=document.querySelector("#l"),N=100;let a=-1,b=-1;
    function draw(){const top=c.scrollTop-l.offsetTop+scrollY,view=Math.max(innerHeight,c.clientHeight),x=Math.max(0,Math.floor(top/${real})-5),y=Math.min(N,Math.ceil((top+view)/50)+5);if(x===a&&y===b)return;a=x;b=y;
    l.style.paddingTop=x*50+"px";l.style.paddingBottom=(N-y)*50+"px";l.innerHTML=Array.from({length:y-x},(_,i)=>'<p style="background:rgb('+(x+i)+',66,66)">Row '+(x+i)+'</p>').join("")}
    c.scrollTop=0;draw();c.addEventListener("scroll",draw);new ResizeObserver(draw).observe(c);c.scrollTop=2500</script>`,
  );
  const page = await open(`${SITE}/rows-${real}`);
  await page.waitForTimeout(200);
  const { columns } = await read(await capture(`${SITE}/rows-${real}`), 1000);
  const shown = Array.from({ length: 100 }, (_, i) => at(columns[0]!, `${i},66,66`).length);
  expect(shown.slice(0, 80)).toEqual(Array.from({ length: 80 }, () => 1));
  if (real === 50) expect(shown).toEqual(Array.from({ length: 100 }, () => 1));
  await page.close();
});

test("a list beside the text that follows the reader is put back to its place (FR-1079)", async () => {
  serve(
    "/follows",
    `<!doctype html><title>Follows</title><style>html,body{margin:0;height:100%;overflow:hidden}#row{display:flex;height:100vh}nav{width:200px;overflow:auto;white-space:pre}main{flex:1;overflow-y:auto}</style>
    <div id="row"><nav>${"entry\n".repeat(90)}</nav><main>${LONG_TEXT}</main></div><script>addEventListener("scroll",()=>{if(scrollY>0)document.querySelector("nav").scrollTop=0})</script>`,
  );
  const page = await open(`${SITE}/follows`);
  const places = () => page.evaluate(() => ["nav", "main"].map((name) => document.querySelector(name)!.scrollTop));
  await page.evaluate(() => {
    document.querySelector("nav")!.scrollTop = 300;
    document.querySelector("main")!.scrollTop = 500;
  });
  await capture(`${SITE}/follows`);
  expect(await places()).toEqual([300, 500]);
  await page.close();
});

const BAR = `<style>header{position:fixed;top:0;left:0;width:100%;height:60px;background:rgb(200,9,9);z-index:2}</style><header style="top:0;"><input id="q" style="background:rgb(9,9,200);width:400px;height:40px"></header>`;
for (const inside of ["the page", "a component"]) test(`the field the person types in keeps the focus: one in a bar of ${inside}; and the page's own transitions do not run (FR-1079)`, async () => {
  serve(
    "/focus",
    `<!doctype html><title>Focus</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}#app{display:flex;flex-direction:column;height:100vh}main{flex:1 1 0;min-height:0;overflow-y:auto;transition:all .6s}</style>
    <div id="app">${inside === "the page" ? BAR : `<x-bar><template shadowrootmode="open">${BAR}</template></x-bar>`}<main>${LONG_TEXT}</main></div>
    <script>window.seen=[];for(const t of ["blur","focusout","focus","transitionrun"])document.addEventListener(t,(e)=>seen.push(t+" "+e.target.localName+" "+(e.propertyName||"")),true)</script>`,
  );
  const page = await ctx.newPage(); // not by open(): the style attributes stay as they are written here
  await page.goto(`${SITE}/focus`);
  await page.bringToFront();
  await page.evaluate(() => {
    const q = (document.querySelector("x-bar")?.shadowRoot ?? document).querySelector<HTMLInputElement>("#q")!;
    q.value = "typed words";
    q.focus();
    q.setSelectionRange(2, 5);
    (window as unknown as { seen: string[] }).seen.length = 0;
  });
  const before = await everything(page);
  const { height, columns } = await read(await capture(`${SITE}/focus`), 200, 640);
  await page.waitForTimeout(200);
  expect(
    await page.evaluate(() => {
      const q = (document.querySelector("x-bar")?.shadowRoot ?? document).querySelector<HTMLInputElement>("#q")!;
      return { on: (document.querySelector("x-bar")?.shadowRoot ?? document).activeElement?.id, chosen: [q.selectionStart, q.selectionEnd], seen: (window as unknown as { seen: string[] }).seen };
    }),
  ).toEqual({ on: "q", chosen: [2, 5], seen: [] });
  expect(height).toBeGreaterThan(2500);
  // The bar and its field stand in the picture once, on the first screen.
  for (const [column, colour] of [[columns[0]!, "9,9,200"], [columns[1]!, "200,9,9"]] as const) {
    expect(at(column, colour).length).toBeGreaterThan(0);
    expect(at(column, colour).every(([, end]) => end! <= 60)).toBe(true);
  }
  expect(await everything(page)).toBe(before);
  await page.close();
});

test("a page that scrolls as a whole keeps its small boxes as they are (FR-1079)", async () => {
  serve("/small", `<!doctype html><title>Small</title><style>body{margin:0;background:#fff}</style><div style="height:300px;overflow:auto;background:rgb(1,2,3)">${words(60)}</div>${words(300)}<div style="height:10px;background:rgb(10,200,30)"></div>`);
  const page = await open(`${SITE}/small`);
  const height = await page.evaluate(() => {
    document.documentElement.style.scrollbarWidth = "none";
    const h = document.documentElement.scrollHeight;
    document.documentElement.removeAttribute("style");
    return h;
  });
  const picture = await read(await capture(`${SITE}/small`), 1279);
  expect(Math.abs(picture.height - height)).toBeLessThanOrEqual(80); // the scroll bar's width breaks the lines elsewhere
  expect(at(picture.columns[0]!, "10,200,30").length).toBeLessThanOrEqual(1);
  await page.close();
});

test("the kept HTML holds the text of components and of frames of the same site, and nothing that is removed from a page (FR-1079)", async () => {
  serve("/frame", `<!doctype html><title>Frame</title><style>p{color:red}</style><base href="/deep/"><body onload="void 'frameHandler'"><script>window.frameScript=1</script><p>wombat words <a href="notes">link</a></p><x-in><template shadowrootmode="open">bilby words</template></x-in>`);
  serve("/frame", "<!doctype html><p>foreign words</p>", "other.example");
  serve(
    "/parts",
    `<!doctype html><title>Parts</title><p>first</p><x-card><template shadowrootmode="open"><style>.gone{display:none}</style><script>window.shadowScript=1</script><template><b onclick="void 'templateHandler'">template words</b></template>
      <p class="gone">not shown</p> <h2>quokka <slot name="who">nobody</slot></h2><p onclick="void 'shadowHandler'"><slot></slot></p></template><b slot="who">numbat</b> dingo</x-card>
      <iframe src="/frame"></iframe><iframe src="http://other.example/frame"></iframe><iframe src="/frame" style="display:none"></iframe>
      <x-shut></x-shut><p>last</p><script>document.querySelector("x-shut").attachShadow({mode:"closed"}).innerHTML="<p>closed words</p>"</script>`,
  );
  const page = await open(`${SITE}/parts`);
  const { html } = await capture(`${SITE}/parts`);
  const text = await reader.evaluate((h) => new DOMParser().parseFromString(h, "text/html").body.textContent!.replace(/\s+/g, " ").trim(), html);
  expect(text).toBe("first not shown quokka numbat dingo wombat words linkbilby words last");
  expect(html).toContain(`href="${SITE}/deep/notes"`);
  expect(html).toContain('<p class="gone" hidden="">');
  expect(html).not.toMatch(/<script|<style|<template|onclick|onload|Handler|foreign words|closed words/);
  await page.close();
});

test("a page whose address is longer than the app accepts is saved under its canonical address (FR-1087)", async () => {
  serve("/search", `<!doctype html><title>Search</title><link rel="canonical" href="${SITE}/search">${words(3)}`);
  const long = `${SITE}/search?q=${"tide+".repeat(500)}`;
  const page = await open(long);
  expect((await capture(long)).url).toBe(`${SITE}/search`);
  await page.close();
});

for (const [name, path, style] of [
  ["the browser's own", "/bar", ""],
  ["one the page has drawn", "/bar-styled", "::-webkit-scrollbar{width:14px;background:rgb(1,1,1)}::-webkit-scrollbar-thumb{background:rgb(2,2,2)}"],
] as const) {
  test(`no piece of the scroll bar is in the picture: ${name} (FR-1086)`, async () => {
    serve(path, `<!doctype html><title>Bar</title><style>html{background:rgb(250,240,230)}body{width:900px}${style}</style>${words(400)}`);
    const page = await open(SITE + path);
    expect(await page.evaluate(() => document.documentElement.clientWidth)).toBeLessThan(1280); // the bar is there
    const { width, height, columns } = await read(await capture(SITE + path), 1270, 1279);
    expect(width).toBe(1280);
    expect(height).toBeGreaterThan(H);
    for (const column of columns) expect(column).toEqual([{ colour: "250,240,230", from: 0, to: height }]);
    expect(await page.evaluate(() => [document.documentElement.clientWidth < 1280, document.documentElement.hasAttribute("style")])).toEqual([true, false]);
    await page.close();
  });
}

for (const on of ["html", "body"]) {
  test(`a page that snaps from section to section has no gap in its picture: set on ${on} (FR-1086)`, async () => {
    serve("/snap", `<!doctype html><title>Snap</title><style>${on}{scroll-snap-type:y mandatory} body{margin:0} section{height:780px;scroll-snap-align:start}</style>${[1, 2, 3, 4].map((i) => `<section style="background:rgb(${i},150,150)"></section>`).join("")}`);
    const page = await open(`${SITE}/snap`);
    await page.evaluate(() => window.scrollTo({ top: 780, behavior: "instant" }));
    const { columns } = await read(await capture(`${SITE}/snap`), 600);
    expect(columns[0]).toEqual([1, 2, 3, 4].map((i) => ({ colour: `${i},150,150`, from: 780 * (i - 1), to: 780 * i })));
    expect(await page.evaluate(() => window.scrollY)).toBe(780);
    await page.close();
  });
}

const FIGURE = `const f=document.createElement("figure");f.append(i);f.insertAdjacentHTML("beforeend","<figcaption>The estuary</figcaption>");e.target.replaceWith(f)`;
for (const [name, path, put] of [
  ["put into places kept for them", "/article", "e.target.append(i)"],
  ["put in the place of others", "/article-replaced", "e.target.replaceWith(i)"],
  ["put in the place of others with their captions", "/article-figures", FIGURE],
  ["put in the place of others, each in a wrapper without a box of its own", "/article-contents", "e.target.replaceWith(i)"],
  ["put as picture elements in the place of others", "/article-picture", 'const w=document.createElement("picture");w.append(i);e.target.replaceWith(w)'],
  ["put before what marks their places, with their captions, in a box of its own", "/article-box", FIGURE.replace("replaceWith", "before")],
] as const) test(`an article that grows while its pictures arrive is photographed to its end, every part once: ${name} (FR-1086)`, async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="rgb(200,30,30)"/></svg>`);
  for (let i = 0; i < 12; i++) serve(`/late-${i}.svg`, { type: "image/svg+xml", body: svg, after: 700 });
  const part = (i: number) => `<h2 style="margin:0;height:40px;background:rgb(${i},100,200)">Part</h2>${words(45)}`;
  // Half of them fetched by the browser when the reader comes near, half put in by the page itself; no sizes given.
  const picture = (i: number) => {
    const later = `<div class="later" data-src="/late-${i}.svg"></div>`;
    if (i % 2) return `<img loading="lazy" style="display:block" src="/late-${i}.svg">`;
    return path === "/article-contents" ? `<div style="display:contents">${later}</div>` : later;
  };
  serve(
    path,
    `<!doctype html><title>Article</title><style>body{margin:0;width:800px;background:#fff}${path === "/article-box" ? "html,body{height:100%;overflow:hidden}main{height:100vh;overflow-y:auto;scrollbar-width:none}" : ""}</style><main>${Array.from({ length: 12 }, (_, i) => part(i) + picture(i)).join("")}<div style="height:50px;background:rgb(10,200,30)"></div></main>
    <script>const o=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){o.unobserve(e.target);const i=new Image();i.style.display="block";i.src=e.target.dataset.src;${put}}},{rootMargin:"300px"});document.querySelectorAll(".later").forEach(d=>o.observe(d))</script>`,
  );
  const page = await open(`${SITE}${path}`);
  const first = await page.evaluate(() => document.documentElement.scrollHeight);
  const { height, columns } = await read(await capture(`${SITE}${path}`), 790);
  const column = columns[0]!;
  if (path === "/article") expect(height).toBe(first + 12 * 500);
  expect(at(column, "10,200,30")).toEqual([[height - 50, height]]);
  for (let i = 0; i < 12; i++) expect(at(column, `${i},100,200`).map(([a, b]) => b! - a!), `part ${i + 1}`).toEqual([40]);
  expect(at(column, "200,30,30").map(([a, b]) => b! - a!)).toEqual(Array.from({ length: 12 }, () => 500));
  await page.close();
});

test("a feed that adds entries as it is scrolled gives the picture of the page as it was, not a longer one (FR-1086)", async () => {
  serve("/entry.svg", { type: "image/svg+xml", body: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="rgb(9,9,9)"/></svg>`) });
  serve(
    "/feed",
    `<!doctype html><title>Feed</title><style>body{margin:0;background:#fff} article{height:300px;background:rgb(100,100,200)}</style><main></main><footer style="height:10px"></footer>
    <script>const m=document.querySelector("main");const add=()=>{for(let i=0;i<4;i++)m.insertAdjacentHTML("beforeend",'<article>Entry<img src="/entry.svg"></article>')};add();
    new IntersectionObserver(e=>{if(e[0].isIntersecting)setTimeout(function more(){add();if(document.querySelector("footer").getBoundingClientRect().top<innerHeight+400)setTimeout(more,100)},100)},{rootMargin:"400px"}).observe(document.querySelector("footer"))</script>`,
  );
  const page = await open(`${SITE}/feed`);
  await page.waitForTimeout(700); // the entries that the page adds by itself, before anything is scrolled
  const first = await page.evaluate(() => document.documentElement.scrollHeight);
  const { height } = await read(await capture(`${SITE}/feed`));
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(first); // it did go on adding
  expect(height).toBe(first);
  await page.close();
});

const PICTURE_ENTRY = `<img style="display:block;height:300px" src="/entry.svg">`;
for (const [name, path, added, before] of [
  ["entries of text", "/feed-text", "<article>Entry</article>".repeat(4)],
  ["pictures alone", "/feed-pictures", PICTURE_ENTRY.repeat(4)],
  ["one picture with the next article's text", "/feed-next", PICTURE_ENTRY + "<p>The next article</p>".repeat(4)],
  ["pictures alone, before its last line", "/feed-before", PICTURE_ENTRY.repeat(4), true],
] as Array<[string, string, string, true?]>) {
  test(`a feed that adds to its page at every scroll is not followed: ${name} (FR-1086)`, async () => {
    serve("/entry.svg", { type: "image/svg+xml", body: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="rgb(9,9,9)"/></svg>`) });
    serve(
      path,
      `<!doctype html><title>Feed</title><style>body{margin:0;background:#fff} article,p{height:300px;margin:0}</style><main>${"<article>Entry</article>".repeat(10)}</main>
      <script>const add=${JSON.stringify(added)};let n=0;addEventListener("scroll",()=>{if(n++<${path === "/feed-next" ? 1 : 50})document.querySelector("main")${before ? `.lastElementChild.insertAdjacentHTML("beforebegin",add)` : `.insertAdjacentHTML("beforeend",add)`}})</script>`,
    );
    const page = await open(SITE + path);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(3000);
    const { height } = await read(await capture(SITE + path));
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(4000); // it did go on adding
    expect(height).toBe(3000);
    await page.close();
  });
}
