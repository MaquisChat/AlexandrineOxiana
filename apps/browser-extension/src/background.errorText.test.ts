/** FR-847 point 3: the popup's text for a refused capture names what is missing (the service's reason, in brackets). */
import { describe, expect, it, vi } from "vitest";

// The background talks to the browser at load time (listeners, storage); a stub that accepts every call is enough here.
vi.mock("webextension-polyfill", () => {
  const stub = (): unknown => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : stub()), apply: () => stub() });
  return { default: stub() };
});

const { errorText } = await import("./background.js");
const { ApiError } = await import("./api.js");

describe("errorText of the background", () => {
  it("a refusal with a reason: the service's sentence, then the reason in brackets", () => {
    expect(errorText(new ApiError("POLICY_DENIED", "This project's rules do not allow that.", 403, "Record a legal basis for identifiable data before storing it"))).toBe(
      "This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)",
    );
  });
  it("a refusal without a reason reads as before", () => {
    expect(errorText(new ApiError("POLICY_DENIED", "This project's rules do not allow that.", 403))).toBe("This project's rules do not allow that.");
  });
  it("an answer that is not a refusal reads its message alone, even with a reason", () => {
    expect(errorText(new ApiError("UNAVAILABLE", "The list of paired browsers could not be read, so it was not changed.", 503, "extension-pairings"))).toBe(
      "The list of paired browsers could not be read, so it was not changed.",
    );
  });
  it("a refusal whose reason is only spaces reads without brackets", () => {
    expect(errorText(new ApiError("POLICY_DENIED", "This project's rules do not allow that.", 403, "  "))).toBe("This project's rules do not allow that.");
  });
  it("an error that is not from the service reads as before", () => {
    expect(errorText(new Error("The page did not answer."))).toBe("The page did not answer.");
  });
});
