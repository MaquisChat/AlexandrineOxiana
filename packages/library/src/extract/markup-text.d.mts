import type { Token } from "./scan.js";
export declare function tokens(s: string): Generator<Token>;
export declare function decodeEntities(s: string): string;
export declare function markupToText(markup: string, maxChars?: number): string;
export declare function cleanText(s: string): string;
