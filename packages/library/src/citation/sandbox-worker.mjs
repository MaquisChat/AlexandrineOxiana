// One capped worker inside the citation helper. The service owns the lifetime
// of the entire helper process. Keep engine and item state per language and
// fully reset the registry and citation state on every render (R88, R89).
import { outputBody } from "../helper-frames.mjs";
import { validatePrepare, validateReceivedRender } from "./sandbox-schema.mjs";
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

const CSL = createRequire(workerData.citeprocFrom)("citeproc");
const styleXml = workerData.styleXml;
const engines = new Map(); // lang -> { engine, items }

function prepare(lang, locales) {
  if (engines.has(lang)) return;
  const items = new Map();
  const xml = (key) => Object.hasOwn(locales, key) ? locales[key] : undefined;
  const locale = (l) => xml(l) ?? xml(lang) ?? xml("en-US") ?? false;
  const engine = new CSL.Engine({ retrieveLocale: locale, retrieveItem: (id) => items.get(id) }, styleXml, lang, true);
  engines.set(lang, { engine, items });
}

function render(req) {
  const e = engines.get(req.lang);
  if (!e) throw new Error("engine not prepared");
  const { engine, items } = e;
  items.clear();
  engine.updateItems([]);
  engine.restoreProcessorState([]);
  for (const it of req.items) items.set(it.id, it);
  engine.setOutputFormat(req.format);
  engine.updateItems([...items.keys()]);
  const bibliography = () => {
    const bib = engine.makeBibliography();
    if (!bib) return "";
    if (req.format === "html") return `${bib[0].bibstart}${bib[1].join("")}${bib[0].bibend}`;
    return bib[1].map((x) => x.trim()).join("\n");
  };
  if (req.kind === "citation") return engine.makeCitationCluster(req.cites);
  if (req.kind === "probe") return `${engine.makeCitationCluster(req.cites)}\n${bibliography()}`;
  return bibliography();
}

// The host handled request 1 (style). Preserve the id from the actual
// request all the way back, including when the processor refuses a style.
let last = 1;
parentPort.on("message", ({ id, type, ...data }) => {
  const invalid = () => parentPort.postMessage({ id, op: "end-host" });
  if (id !== last + 1 || id > 0xffffffff) return invalid();
  last = id;
  try {
    if (type === "prepare") validatePrepare(data);
    else if (type === "render") validateReceivedRender(data);
    else return invalid();
    if (engines.has(data.lang) !== (type === "render")) return invalid();
  } catch {
    return invalid();
  }

  let out;
  try {
    if (type === "prepare") prepare(data.lang, data.locales);
    else out = render(data);
  } catch {
    parentPort.postMessage({ id, op: "refused" });
    return;
  }
  if (type === "prepare") {
    parentPort.postMessage({ id, op: "prepared" });
    return;
  }
  try {
    outputBody(out);
  } catch {
    return invalid();
  }
  parentPort.postMessage({ id, op: "out", out });
});
