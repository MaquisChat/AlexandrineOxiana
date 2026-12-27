/**
 * FR-923, FR-934: "Try again" goes away by itself (its read was answered, or the page says the sentence now). If it had
 * the focus, the focus goes to the page's own "Try again" or, with none, to the screen's heading, never to nothing; focus
 * that is on something real is never moved.
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useRef, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { PageReads, usePageHost, usePageRead } from "./PageReads";
import { TryAgain } from "./TryAgain";

/** A screen with its heading, another control, a place that can take the focus over, and its "Try again" while `offered`. */
function Screen({ offered, heading = true, onPress = () => {}, takeOver = false }: { offered: boolean; heading?: boolean; onPress?: () => void; takeOver?: boolean }) {
  const title = useRef<HTMLHeadingElement>(null);
  const page = useRef<HTMLButtonElement>(null);
  return (
    <>
      {heading && (
        <h1 ref={title} tabIndex={-1}>
          Screen
        </h1>
      )}
      <button type="button">Other</button>
      <button type="button" ref={page}>
        Page
      </button>
      {offered && <TryAgain focusTo={title} onPress={onPress} {...(takeOver ? { onGoneWithFocus: () => page.current?.focus() } : {})} />}
    </>
  );
}
const button = (name: string) => screen.getByRole("button", { name });
const title = () => screen.getByRole("heading", { level: 1 });

const MODES: Array<[string, (c: ReactNode) => ReactNode]> = [
  ["plain", (c) => c],
  ["strict mode", (c) => <StrictMode>{c}</StrictMode>],
];

describe.each(MODES)("TryAgain that goes away without being pressed (%s)", (_name, wrap) => {
  it("with the focus on it: the focus goes to the heading", () => {
    const view = render(wrap(<Screen offered />));
    button("Try again").focus();
    view.rerender(wrap(<Screen offered={false} />));
    expect(document.activeElement).toBe(title());
  });

  it("with the focus on another control: it stays there", () => {
    const view = render(wrap(<Screen offered />));
    button("Try again").focus();
    button("Other").focus();
    view.rerender(wrap(<Screen offered={false} />));
    expect(document.activeElement).toBe(button("Other"));
  });

  it("with the focus nowhere: nothing takes it", () => {
    const view = render(wrap(<Screen offered />));
    expect(document.activeElement).toBe(document.body);
    view.rerender(wrap(<Screen offered={false} />));
    expect(document.activeElement).toBe(document.body);
  });

  it("where the page took the focus over, it stays with the page", () => {
    const view = render(wrap(<Screen offered takeOver />));
    button("Try again").focus();
    view.rerender(wrap(<Screen offered={false} takeOver />));
    expect(document.activeElement).toBe(button("Page"));
  });

  it("with the heading gone too: nothing happens", () => {
    const view = render(wrap(<Screen offered />));
    button("Try again").focus();
    view.rerender(wrap(<Screen offered={false} heading={false} />));
    expect(document.activeElement).toBe(document.body);
    view.unmount();
    expect(document.activeElement).toBe(document.body);
  });

  it("offered again: the focus is not taken back from the heading", () => {
    const view = render(wrap(<Screen offered />));
    button("Try again").focus();
    view.rerender(wrap(<Screen offered={false} />));
    view.rerender(wrap(<Screen offered />));
    expect(document.activeElement).toBe(title());
  });

  it("pressed, it says so once, and the focus goes to the heading when it goes", async () => {
    const onPress = vi.fn();
    const view = render(wrap(<Screen offered onPress={onPress} takeOver />));
    await userEvent.setup().click(button("Try again"));
    expect(onPress).toHaveBeenCalledOnce();
    view.rerender(wrap(<Screen offered={false} takeOver />));
    expect(document.activeElement).toBe(title());
  });
});

describe("TryAgain of a screen inside a page (usePageHost, usePageRead)", () => {
  const LATE = "The library service did not answer in time.";
  const GONE = "The library service could not be reached.";
  const idle = { out: () => false, retry: () => {} };

  function Part({ sentence }: { sentence: string | undefined }) {
    const title = useRef<HTMLHeadingElement>(null);
    const { yields, retryAll, handFocus } = usePageRead("part", { sentence, ...idle });
    return (
      <>
        <h2 ref={title} tabIndex={-1}>
          Part
        </h2>
        {sentence !== undefined && !yields && <TryAgain focusTo={title} onPress={retryAll} onGoneWithFocus={handFocus} />}
      </>
    );
  }
  /** `part`: null, the part is closed; else its unanswered read's sentence, if any. */
  function Page({ own, part }: { own?: string; part: { sentence?: string } | null }) {
    const picker = useRef<HTMLButtonElement>(null);
    const { page, sentence, retryAll, tryAgainRef } = usePageHost({ sentence: own, ...idle });
    return (
      <>
        <button type="button" ref={picker}>
          Picker
        </button>
        <div data-testid="page">{sentence !== undefined && <TryAgain focusTo={picker} onPress={retryAll} buttonRef={tryAgainRef} />}</div>
        <PageReads value={page}>{part && <Part sentence={part.sentence} />}</PageReads>
      </>
    );
  }
  const offered = () => screen.getByRole("button", { name: "Try again" });
  const pagesOwn = () => screen.getByTestId("page").querySelector("button");

  it("the page says the sentence now: its “Try again” has the focus", () => {
    const view = render(<Page part={{ sentence: LATE }} />);
    act(() => offered().focus());
    view.rerender(<Page own={GONE} part={{ sentence: LATE }} />);
    expect(pagesOwn()).toBe(offered());
    expect(document.activeElement).toBe(offered());
  });

  it("the part is closed as the page's own read goes unanswered: the page's “Try again” takes no focus", () => {
    const view = render(<Page part={{ sentence: LATE }} />);
    act(() => offered().focus());
    view.rerender(<Page own={GONE} part={null} />);
    expect(pagesOwn()).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
    view.rerender(<Page own={GONE} part={{}} />);
    expect(document.activeElement).toBe(document.body);
  });

  it("the part's read is answered: the focus goes to the part's heading", () => {
    const view = render(<Page part={{ sentence: LATE }} />);
    act(() => offered().focus());
    view.rerender(<Page part={{}} />);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2 }));
  });
});
