import { describe, expect, it } from "vitest";
import { failureGroups } from "../index.js";

describe("failureGroups (R393; FR-701 ii: one function for the report and the screen)", () => {
  it("groups failures by reason, in the order each reason first occurs, with their items in order", () => {
    expect(
      failureGroups([
        { item: "a.pdf", reason: "Unreadable." },
        { item: "b.pdf", reason: "Outside." },
        { item: "c.pdf", reason: "Unreadable." },
      ]),
    ).toEqual([
      { reason: "Unreadable.", items: ["a.pdf", "c.pdf"] },
      { reason: "Outside.", items: ["b.pdf"] },
    ]);
    expect(failureGroups([])).toEqual([]);
  });
});
