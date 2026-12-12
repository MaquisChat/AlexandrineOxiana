export declare function articleText(html: string, opts: { minChars: number; maxChars: number; wholeOnly?: boolean }): string | null | undefined;
export declare function blockText(root: unknown, maxChars: number): string;
export declare function cut(s: string, max: number): string;
export declare function socialPostText(html: string, postId: string, maxChars: number): string | null;
