import { expect, it } from "vitest";
import type { CslItem } from "@ao/core";

const prepare = { lang: "eo", locales: { ["__proto__"]: "a", constructor: "b", eo: "c" } };
const item = { id: "a", type: "book", title: "A" };
const render = { kind: "probe", lang: "eo", format: "html", items: [item] };

it("allows typed CSL fields, arbitrary locales, date parts, names and cites", async () => {
  const { validatePrepare, validateRender } = await import("./sandbox-schema.mjs");
  const fields: Required<CslItem> = {
    ...item, author: [{ given: "A", family: "B" }], editor: [{ literal: "C" }], translator: [],
    interviewer: [{}], contributor: [], "container-title": "", publisher: "", "publisher-place": "",
    volume: "", issue: "", page: "", edition: "", "number-of-pages": "", "collection-title": "",
    "collection-number": "", number: "", issued: { "date-parts": [[2020, 1, 1], [-300], []] },
    accessed: { "date-parts": [[-0.5, 1e100]] }, URL: "", DOI: "", ISBN: "", ISSN: "",
    genre: "", medium: "", language: "", "citation-key": "",
  };
  validatePrepare(prepare);
  validatePrepare({ ...prepare, locales: Object.create(null) });
  validateRender(render);
  validateRender({ ...render, items: [fields], cites: [{ id: "", label: "other" }] });
});

it("requires exact objects at both boundaries, even for the public request", async () => {
  const { validatePrepare, validateRender, splitRequest } = await import("./sandbox-schema.mjs");
  const request = { ...prepare, ...render, styleXml: "" };
  expect(splitRequest(request)).toEqual({ prepare, render, styleXml: "" });
  expect(() => splitRequest({ ...request, op: "render" })).toThrow();
  expect(() => splitRequest({ ...request, styleXml: undefined })).toThrow();
  for (const bad of [null, [], {}, { ...prepare, id: 9 }, { ...prepare, lang: 2 }, { ...prepare, locales: [] },
    { ...prepare, locales: { eo: undefined } }, { ...prepare, locales: { eo: null } }]) {
    expect(() => validatePrepare(bad)).toThrow();
  }
  for (const bad of [null, {}, { ...render, kind: "style" }, { ...render, format: "xml" }, { ...render, lang: undefined },
    { ...render, styleXml: "" }, { ...render, items: {} }, { ...render, cites: [item] },
    { ...render, cites: [{ locator: "" }] }, { ...render, cites: [{ id: "", label: 4 }] }]) {
    expect(() => validateRender(bad)).toThrow();
  }
});

it("rejects unexpected and ill-typed nested fields and nonfinite values", async () => {
  const { validateRender } = await import("./sandbox-schema.mjs");
  for (const bad of [null, [], { ...item, id: 1 }, { ...item, type: undefined }, { ...item, isbn: "x" },
    { ...item, ISSN: 3 }, { ...item, author: [{ name: "name" }] }, { ...item, translator: [null] },
    { ...item, contributor: [{ literal: false }] }, { ...item, issued: { year: 2000 } },
    ...[[[NaN]], [[Infinity]], [-2], [["2020"]], [null]].map((parts) => ({ ...item, issued: { "date-parts": parts } })),
  ]) {
    expect(() => validateRender({ ...render, items: [bad] })).toThrow();
  }
});

it("only visits plain data and never invokes input code", async () => {
  const { validateRender, splitRequest } = await import("./sandbox-schema.mjs");
  let read = false;
  const getter = () => { read = true; return "private"; };
  const bad = Object.defineProperty({ ...item }, "title", { get: getter });
  const proxy = new Proxy(item, { get: getter });
  const items = Object.defineProperty([item], "0", { get: getter });
  const req = Object.defineProperty({ ...prepare, ...render }, "styleXml", { get: getter });
  expect(() => splitRequest(req)).toThrow();
  for (const value of [[bad], [proxy], [Object.create(item)], items, Array(100), Object.assign([item], { extra: 1 })]) {
    expect(() => validateRender({ ...render, items: value })).toThrow();
  }
  expect(read).toBe(false);
});
