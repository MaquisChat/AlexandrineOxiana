import type { SandboxRequest } from "./sandbox.js";

type Prepare = Pick<SandboxRequest, "lang" | "locales">;
type Render = Omit<SandboxRequest, "styleXml" | "locales">;
type Visitor = (value: string | number | object, key: string | undefined, comma: boolean) => void;

export function splitRequest(value: unknown): { styleXml: string; prepare: Prepare; render: Render };
export function validatePrepare(value: unknown, visit?: Visitor): void;
export function validateRender(value: unknown, visit?: Visitor): void;
