/**
 * FR-756: "Try again" after a screen's first read got no answer (or none in time, `readWithin`). Pressed, the screen
 * reads again and the button goes away with its alert; focus, which was on it, then goes to `focusTo` (the screen's
 * heading, `tabIndex={-1}`) rather than to the page. If the read is given up again, the alert and the button come back.
 * `onGoneWithFocus` (R641 C2): called when the button goes while it has focus and was not pressed (its page took the
 * sentence over), so the page can give the focus to its own "Try again". `buttonRef`: the button, for a page whose own
 * "Try again" this is and which gives it that focus (`usePageHost`'s `tryAgainRef`).
 * FR-934: where no page's button takes that focus, it goes to `focusTo` too. Focus on anything real is never moved, and a
 * screen left (no `focusTo` in the page any more) moves nothing.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export function TryAgain({ onPress, focusTo, onGoneWithFocus, buttonRef }: { onPress: () => void; focusTo: RefObject<HTMLElement | null>; onGoneWithFocus?: () => void; buttonRef?: RefObject<HTMLButtonElement | null> }) {
  const pressed = useRef(false);
  const own = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? own;
  const gone = useRef(onGoneWithFocus);
  gone.current = onGoneWithFocus;
  /** The button left with focus and was not pressed. */
  const leftWithFocus = useRef(false);
  // A layout clean-up runs while the button is still in the page, so whether it has focus can still be seen.
  useLayoutEffect(() => {
    // Set back at each set-up: under strict mode the clean-up runs once while the button stays.
    leftWithFocus.current = false;
    const el = button.current;
    return () => {
      if (pressed.current || !el || document.activeElement !== el) return;
      leftWithFocus.current = true;
      gone.current?.();
    };
  }, []);
  // Judged after the page's layout effects, so after its own "Try again" took the focus, if it did.
  useEffect(
    () => () => {
      if (!pressed.current && !leftWithFocus.current) return;
      const now = document.activeElement;
      if (!now || now === document.body || !now.isConnected) focusTo.current?.focus();
    },
    [focusTo],
  );
  return (
    <p>
      <button
        type="button"
        ref={button}
        onClick={() => {
          pressed.current = true;
          onPress();
        }}
      >
        Try again
      </button>
    </p>
  );
}
