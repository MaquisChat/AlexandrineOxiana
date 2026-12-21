// One schema for the public sandbox input and the helper's parsed JSON. These are
// the data types in @ao/core's csl-map.ts and render.ts and library's sandbox.ts.
// The route's language and locator limits do not apply to the public API.
import { isProxy } from "node:util/types";

const text = "string";
const record = (fields, required = []) => ({ fields, required });
const names = [record({ family: text, given: text, literal: text })];
const date = record({ "date-parts": [["number"]] }, ["date-parts"]);
const item = record({
  id: text, type: text, title: text, "container-title": text,
  author: names, editor: names, translator: names, interviewer: names, contributor: names,
  publisher: text, "publisher-place": text, volume: text, issue: text, page: text,
  edition: text, "number-of-pages": text, "collection-title": text, "collection-number": text,
  number: text, issued: date, accessed: date, URL: text, DOI: text, ISBN: text, ISSN: text,
  genre: text, medium: text, language: text, "citation-key": text,
}, ["id", "type"]);
const cite = record({ id: text, locator: text, label: text }, ["id"]);
const prepare = record({ lang: text, locales: "locales" }, ["lang", "locales"]);
const render = record({
  kind: new Set(["citation", "bibliography", "probe"]),
  lang: text, format: new Set(["text", "html", "rtf"]), items: [item], cites: [cite],
}, ["kind", "lang", "format", "items"]);

function invalid() {
  throw new Error();
}

function plain(value) {
  if (!value || typeof value !== "object" || isProxy(value)) invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) invalid();
}

// Accessors and proxies could edit already measured fields during the very same turn.
function read(value, key) {
  const property = Object.getOwnPropertyDescriptor(value, key);
  if (!property?.enumerable || !Object.hasOwn(property, "value")) invalid();
  return property.value;
}

// Validate only the envelope here. Walk the two JSON bodies separately below
// so the sender can measure each frame and stop at the combined byte limit.
export function splitRequest(value) {
  plain(value);
  for (const key of Reflect.ownKeys(value)) {
    if (key !== "styleXml" && key !== "locales" && !Object.hasOwn(render.fields, key)) invalid();
  }
  const styleXml = read(value, "styleXml");
  if (typeof styleXml !== "string") invalid();
  const lang = read(value, "lang");
  const body = { kind: read(value, "kind"), lang, format: read(value, "format"), items: read(value, "items") };
  if (Object.hasOwn(value, "cites")) body.cites = read(value, "cites");
  return { styleXml, prepare: { lang, locales: read(value, "locales") }, render: body };
}

// The optional visitor counts one node at a time, in JSON order. Only a record's
// optional properties can be undefined. Such properties produce no wire bytes.
function walk(value, schema, visit, key, comma = false, inItem = false) {
  if (schema === text || schema === "number" || schema instanceof Set) {
    if (schema === text ? typeof value !== "string" : schema === "number" ? !Number.isFinite(value) : !schema.has(value)) invalid();
    visit?.(value, key, comma, inItem);
    return;
  }
  if (Array.isArray(schema)) {
    if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) invalid();
    visit?.(value, key, comma, inItem);
    for (let i = 0; i < value.length; i++) walk(read(value, i), schema[0], visit, undefined, i > 0, inItem);
    // Check named properties only after the bounded walk, never make an index
    // array up front. A hole or an accessor already failed in read().
    let count = 0;
    for (const k in value) if (Object.hasOwn(value, k) && ++count > value.length) invalid();
    if (Object.getOwnPropertySymbols(value).length) invalid();
    return;
  }
  plain(value);
  visit?.(value, key, comma, inItem);
  const locales = schema === "locales";
  if (!locales) {
    for (const k of schema.required) if (!Object.hasOwn(value, k)) invalid();
  }
  let more = false;
  for (const k of Reflect.ownKeys(value)) {
    if (typeof k !== "string" || (!locales && !Object.hasOwn(schema.fields, k))) invalid();
    const field = read(value, k);
    if (field === undefined && !locales && !schema.required.includes(k)) continue;
    walk(field, locales ? text : schema.fields[k], visit, k, more, inItem || schema === item);
    more = true;
  }
}

export function validatePrepare(value, visit) {
  walk(value, prepare, visit);
}

export function validateRender(value, visit) {
  walk(value, render, visit);
}
