/**
 * Text the user typed or that came from a source (titles, captions, transcripts, notes). Always
 * rendered with `dir="auto"` so right-to-left text (Arabic, Hebrew, ...) is laid out correctly
 * whatever the interface direction (spec 8A.2). Use this for every such string. It takes no style:
 * colours and fonts come from tokens through classes (R105).
 */
import type { ReactNode } from "react";

export interface UserTextProps {
  children: ReactNode;
  as?: "span" | "p" | "div" | "blockquote" | "h1" | "h2" | "h3" | "td" | "li";
  /** BCP 47 language of the text, when known. */
  lang?: string;
  className?: string;
  id?: string;
  "data-testid"?: string;
}

export function UserText({ children, as: Tag = "span", lang, className, id, "data-testid": testId }: UserTextProps) {
  return (
    <Tag id={id} dir="auto" lang={lang} className={className} data-testid={testId}>
      {children}
    </Tag>
  );
}

/**
 * Text from outside put where an element cannot go (an `<option>`): wrapped in the Unicode isolate marks (FSI … PDI), so
 * a right-to-left name keeps its own direction and does not move what follows it (R463 M7, as FR-158 does with UserText).
 */
export const isolated = (text: string): string => `\u2068${text}\u2069`;
