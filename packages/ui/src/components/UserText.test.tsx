/** `UserText`: the tag asked for, always `dir="auto"`, and an id only when one is given (FR-995 (3)). */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { UserText } from "./UserText";

afterEach(cleanup);

describe("UserText", () => {
  it("passes an id to its element, and renders no id attribute without one", () => {
    const withId = render(<UserText as="h1" id="a-heading">An invented title</UserText>).container.firstElementChild!;
    expect(withId.tagName).toBe("H1");
    expect(withId.id).toBe("a-heading");
    expect(withId.getAttribute("dir")).toBe("auto");
    expect(withId.textContent).toBe("An invented title");
    cleanup();
    const without = render(<UserText>An invented title</UserText>).container.firstElementChild!;
    expect(without.tagName).toBe("SPAN");
    expect(without.hasAttribute("id")).toBe(false);
    expect(without.getAttribute("dir")).toBe("auto");
    expect([...without.attributes].map((a) => a.name)).toEqual(["dir"]);
  });
});
