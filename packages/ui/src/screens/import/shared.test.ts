import { describe, expect, it } from "vitest";
import { LIBRARY_CLOSED_TEXT, LIBRARY_FOLDER_GONE_TEXT } from "@ao/shared";
import { ApiClientError } from "../../api/client";
import { errorText } from "./shared";

describe("errorText of the import screens (R441 a)", () => {
  it("a full disk is shown in the service's own words, with no lead and nothing after", () => {
    const message = "The disk is full. Free some space and try again.";
    const err = new ApiClientError(503, { code: "DISK_FULL", message });
    expect(errorText(err)).toBe(message);
  });

  it("R551 M5: a change refused by a closed library is said in its one sentence", () => {
    const err = new ApiClientError(409, { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT });
    expect(errorText(err)).toBe("That library has been closed, so nothing was changed.");
  });
});

describe("errorText of the import screens: a LIBRARY_OFFLINE in the service's own words (FR-795, R776 point 7)", () => {
  it("with S6 says S6 alone; with 'No library is open.' says that alone; with no message, the screens' lead", () => {
    expect(errorText(new ApiClientError(503, { code: "LIBRARY_OFFLINE", message: LIBRARY_FOLDER_GONE_TEXT, reason: "offline" }))).toBe(LIBRARY_FOLDER_GONE_TEXT);
    expect(errorText(new ApiClientError(503, { code: "LIBRARY_OFFLINE", message: "No library is open." }))).toBe("No library is open.");
    expect(errorText(new ApiClientError(503, { code: "LIBRARY_OFFLINE", message: "" }))).toBe("The library's folder cannot be reached (is the drive connected?).");
    expect(errorText(new ApiClientError(503, { code: "LIBRARY_OFFLINE", message: " " }))).toBe("The library's folder cannot be reached (is the drive connected?).");
  });
});

describe("errorText of the import screens follows the one rule for an unavailable service (FR-779)", () => {
  const LEAD = "The library service could not be reached.";

  it.each([
    ["not reached", new ApiClientError(0, { code: "UNAVAILABLE", message: LEAD }), LEAD],
    ["given up at its time limit: its own sentence alone (R716)", new ApiClientError(0, { code: "UNAVAILABLE", message: "The library service did not answer in time." }), "The library service did not answer in time."],
    ["reached, in its own words", new ApiClientError(503, { code: "UNAVAILABLE", message: "The folder did not answer. Try again when it is reachable." }), "The folder did not answer. Try again when it is reachable."],
    ["reached, with no message", new ApiClientError(503, { code: "UNAVAILABLE", message: "" }), LEAD],
    ["reached, with a blank message: as no message (R718)", new ApiClientError(503, { code: "UNAVAILABLE", message: "  " }), LEAD],
  ])("%s", (_name, err, shown) => {
    expect(errorText(err)).toBe(shown);
  });

  it("a reason that is a code word is never shown; one that is a sentence for people is", () => {
    expect(errorText(new ApiClientError(503, { code: "WORKER_UNAVAILABLE", message: "The media helper is not running.", reason: "The media helper is not set up yet. Run `pnpm setup:py` once, then try again." }))).toBe(
      "A background helper is not running yet; try again shortly. The media helper is not running.",
    );
    expect(errorText(new ApiClientError(409, { code: "CONFLICT", message: "This import is not running.", reason: "finished" }))).toBe(
      "This cannot be done in the import's current state. This import is not running.",
    );
    expect(errorText(new ApiClientError(503, { code: "UNAVAILABLE", message: "The list of paired browsers could not be read, so it was not changed.", reason: "extension-pairings" }))).toBe(
      "The list of paired browsers could not be read, so it was not changed.",
    );
    expect(errorText(new ApiClientError(403, { code: "POLICY_DENIED", message: "This project's rules do not allow that.", reason: "Record a legal basis for identifiable data before storing it" }))).toBe(
      "This project's rules do not allow that. (Record a legal basis for identifiable data before storing it)",
    );
    expect(errorText(new ApiClientError(403, { code: "POLICY_DENIED", message: "This project's rules do not allow that." }))).toBe("This project's rules do not allow that.");
    expect(errorText(new ApiClientError(403, { code: "POLICY_DENIED", message: "", reason: "Record a legal basis for identifiable data before storing it" }))).toBe(
      "The project's rules do not allow this. (Record a legal basis for identifiable data before storing it)",
    );
    expect(errorText(new ApiClientError(403, { code: "POLICY_DENIED", message: "  ", reason: "Record a legal basis for identifiable data before storing it" }))).toBe(
      "The project's rules do not allow this. (Record a legal basis for identifiable data before storing it)",
    );
  });
});
