import type { SandboxRequest } from "./sandbox.js";

type Prepare = Pick<SandboxRequest, "lang" | "locales">;
type Render = Omit<SandboxRequest, "styleXml" | "locales">;
type Visitor = (value: string | number | object, key: string | undefined, comma: boolean, inItem: boolean) => void;

export function splitRequest(value: unknown): { styleXml: string; prepare: unknown; render: unknown };
export function validatePrepare(value: unknown, visit?: Visitor): asserts value is Prepare;
export function validateRender(value: unknown, visit?: Visitor): asserts value is Render;
/** Only for the helper's freshly JSON-parsed or structured-cloned data. */
export function validateReceivedRender(value: unknown): asserts value is Render;
