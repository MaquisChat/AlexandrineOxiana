import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";

export const PASTED_TITLE = "Field Notes on the Ember Marsh";
export const PASTED_RARE_WORD = "vesperquartz";
export const PASTED_AUTHOR = "Talia Fen";
export const PASTED_PUBLICATION_DATE = "2024-04-17";

const HOST = "127.0.0.1";
const IMAGE_TYPE = "image/svg+xml";
const HTML_TYPE = "text/html; charset=utf-8";
const FIXTURES = new URL("../tests/fixtures/pages/pasted/", import.meta.url);

async function listen(server: Server): Promise<number> {
  server.listen(0, HOST);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback fixture port");
  return address.port;
}

function closeServer(server: Server): Promise<void> {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeAllConnections();
  return closed;
}

/** Serve fixed synthetic content and count hits to a second origin that capture should block. */
export async function startPastedSite() {
  const [template, image, consent] = await Promise.all([
    readFile(new URL("article.html", FIXTURES), "utf8"),
    readFile(new URL("marsh.svg", FIXTURES)),
    readFile(new URL("consent.html", FIXTURES), "utf8"),
  ]);

  let privateRequests = 0;
  let lazyRequests = 0;
  let slowRequests = 0;
  const privateServer = createServer((req, res) => {
    privateRequests += 1;
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" }).end();
    } else if (req.url === "/private-image.svg") {
      res.writeHead(200, { "content-type": IMAGE_TYPE }).end(image);
    } else if (req.url === "/private-fetch") {
      res.writeHead(204).end();
    } else {
      res.writeHead(404).end();
    }
  });
  const privatePort = await listen(privateServer);
  const html = template.replaceAll("{{privateOrigin}}", `http://${HOST}:${privatePort}`);

  const site = createServer((req, res) => {
    res.setHeader("cache-control", "no-store");
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" }).end();
    } else if (req.url === "/article") {
      res.writeHead(200, { "content-type": HTML_TYPE }).end(html);
    } else if (req.url === "/consent") {
      res.writeHead(403, { "content-type": HTML_TYPE }).end(consent);
    } else if (req.url === "/lazy.svg") {
      lazyRequests += 1;
      res.writeHead(200, { "content-type": IMAGE_TYPE }).end(image);
    } else if (req.url === "/slow") {
      slowRequests += 1;
      // Leave navigation loading until the client aborts or the fixture closes.
      res.writeHead(200, { "content-type": HTML_TYPE }).flushHeaders();
    } else {
      res.writeHead(404).end();
    }
  });
  let port: number;
  try {
    port = await listen(site);
  } catch (error) {
    await closeServer(privateServer);
    throw error;
  }

  const origin = `http://${HOST}:${port}`;
  let closing: Promise<void> | undefined;
  return {
    port,
    article: `${origin}/article`,
    consent: `${origin}/consent`,
    slow: `${origin}/slow`,
    privateRequests: () => privateRequests,
    lazyRequests: () => lazyRequests,
    slowRequests: () => slowRequests,
    close() {
      closing ??= Promise.all([closeServer(site), closeServer(privateServer)]).then(() => {});
      return closing;
    },
  };
}
