import { expect, it, vi } from "vitest";
import { splitRequest, validatePrepare, validateRender, validateRender as validateReceivedRender } from "./sandbox-schema.mjs";
import type { CslItem } from "@ao/core";

const prepare = { lang: "eo", locales: { ["__proto__"]: "a", constructor: "b", eo: "c" } };
const item = { id: "a", type: "book", title: "A" };
const render = { kind: "probe", lang: "eo", format: "html", items: [item] };

it("allows typed CSL fields, arbitrary locales, date parts, names and cites", () => {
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
  const full = { ...render, items: [fields], cites: [{ id: "", label: "other" }] };
  validateRender(full);
  validateReceivedRender(structuredClone(full));
});

it("validates parsed and cloned renders in place without reading property descriptors", () => {
  const json = JSON.stringify({ ...render, items: [{ title: "A", type: "book", id: "a" }] });
  const parsed = JSON.parse(json);
  for (const data of [parsed, structuredClone(parsed)]) {
    const descriptors = vi.spyOn(Object, "getOwnPropertyDescriptor");
    let reads: number;
    try {
      validateReceivedRender(data);
      reads = descriptors.mock.calls.length;
    } finally {
      descriptors.mockRestore();
    }
    expect(reads).toBe(0);
    expect(JSON.stringify(data)).toBe(json);
  }
});

it("checks holes and extra array keys after cloning and allows undefined only on optional fields", () => {
  validateReceivedRender(structuredClone({ ...render, items: [{ ...item, title: undefined }], cites: undefined }));
  for (const items of [Array(1), Object.assign([item], { extra: true }), [{ ...item, id: undefined }]]) {
    const data = structuredClone({ ...render, items });
    expect(() => validateReceivedRender(data)).toThrow();
  }
});

it("requires exact objects at both boundaries, even for the public request", () => {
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
    const data = structuredClone(bad);
    expect(() => validateReceivedRender(data)).toThrow();
  }
});

it("rejects unexpected and ill-typed nested fields and nonfinite values", () => {
  for (const bad of [null, [], { ...item, id: 1 }, { ...item, type: undefined }, { ...item, isbn: "x" },
    { ...item, ["__proto__"]: 1 }, { ...item, constructor: "" },
    { ...item, ISSN: 3 }, { ...item, author: [{ name: "name" }] }, { ...item, translator: [null] },
    { ...item, contributor: [{ literal: false }] }, { ...item, issued: { year: 2000 } },
    ...[[[NaN]], [[Infinity]], [-2], [["2020"]], [null]].map((parts) => ({ ...item, issued: { "date-parts": parts } })),
  ]) {
    expect(() => validateRender({ ...render, items: [bad] })).toThrow();
    const data = structuredClone({ ...render, items: [bad] });
    expect(() => validateReceivedRender(data)).toThrow();
  }
});

it("only visits plain data and never invokes input code", () => {
  let read = false;
  const getter = () => { read = true; return "private"; };
  const bad = Object.defineProperty({ ...item }, "title", { get: getter });
  const proxy = new Proxy(item, { get: getter });
  const items = Object.defineProperty([item], "0", { get: getter });
  const req = Object.defineProperty({ ...prepare, ...render }, "styleXml", { get: getter });
  expect(() => splitRequest(req)).toThrow();
  const hidden = Object.defineProperty({ ...item }, "title", { enumerable: false });
  for (const value of [[bad], [proxy], [Object.create(item)], [hidden], [{ ...item, [Symbol()]: 1 }],
    items, Array(100), Object.assign([item], { extra: 1 })]) {
    expect(() => validateRender({ ...render, items: value })).toThrow();
  }
  expect(read).toBe(false);
});
