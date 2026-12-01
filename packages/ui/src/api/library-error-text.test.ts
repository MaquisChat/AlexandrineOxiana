import { describe, expect, it } from "vitest";
import { LIBRARY_CLOSED_TEXT, LIBRARY_FOLDER_GONE_TEXT, backupClosedSentence } from "@ao/shared";
import { ApiClientError } from "./client";
import { REASON_SHOWN_FOR, errorText } from "./library";

describe("errorText (R441 a)", () => {
  it("a full disk is shown in the service's own words, with no lead and nothing after", () => {
    const message = "The disk is full. Free some space and try again.";
    const err = new ApiClientError(503, { code: "DISK_FULL", message });
    expect(errorText(err, "fallback")).toBe(message);
  });

  it("R551 M5: a change refused by a closed library says \"That library has been closed, so nothing was changed.\" once, not the offline sentence", () => {
    const err = new ApiClientError(409, { code: "LIBRARY_CLOSED", message: LIBRARY_CLOSED_TEXT });
    expect(errorText(err, "fallback")).toBe("That library has been closed, so nothing was changed.");
    expect(errorText(new ApiClientError(409, { code: "LIBRARY_CLOSED", message: "" }), "fallback")).toBe(LIBRARY_CLOSED_TEXT);
  });

  it("R551 I2, M5: a cancelled backup is said in its own sentence alone", () => {
    const message = backupClosedSentence("Harbour ledgers");
    expect(errorText(new ApiClientError(409, { code: "LIBRARY_CLOSED", message }), "fallback")).toBe(
      "The library was closed or went offline before the backup of Harbour ledgers was finished, so no backup was made. Back it up again when the library is open.",
    );
  });
});

describe("errorText: the lead for an unavailable service only where it was not reached (FR-779)", () => {
  const LEAD = "The library service could not be reached.";
  const SETTINGS = "The setting for keeping this Mac awake could not be read, so it was not changed.";

  it.each([
    ["not reached (no answer at all)", new ApiClientError(0, { code: "UNAVAILABLE", message: LEAD }), LEAD],
    ["not reached (given up at its time limit): its own sentence alone (R716)", new ApiClientError(0, { code: "UNAVAILABLE", message: "The library service did not answer in time." }), "The library service did not answer in time."],
    ["reached, with a sentence of its own", new ApiClientError(503, { code: "UNAVAILABLE", message: SETTINGS, reason: "background" }), SETTINGS],
    ["reached, a missing resource", new ApiClientError(503, { code: "UNAVAILABLE", message: "The citation styles are not installed." }), "The citation styles are not installed."],
    ["reached, with no message", new ApiClientError(503, { code: "UNAVAILABLE", message: "" }), LEAD],
    ["reached, with no message and a reason code", new ApiClientError(503, { code: "UNAVAILABLE", message: "", reason: "closed" }), LEAD],
    ["reached, with a blank message: as no message (R718)", new ApiClientError(503, { code: "UNAVAILABLE", message: "   " }), LEAD],
  ])("%s", (_name, err, shown) => {
    expect(errorText(err, "fallback")).toBe(shown);
  });

  it("a reason that is a code word is never shown, whatever the code", () => {
    const codes: Array<[string, string, string]> = [
      ["UNAVAILABLE", "The citation styles are not installed.", "background"],
      ["CONFLICT", "This import is not running.", "finished"],
      ["CONFLICT", "That change can no longer be chosen.", "allowed: none"],
      ["READ_ONLY", "This library is open read-only, so nothing can be changed.", "locked-by-other-device"],
      ["WORKER_UNAVAILABLE", "The media helper is not running.", "the media worker is not reachable (connect ECONNREFUSED)"],
      ["TOOL_FAILED", "The tool could not be installed or updated.", "TOOL_INSTALL_FAILED"],
      ["INTERNAL", "The media helper could not finish the job.", "speech-small"],
      // R718: the media helper's notes look like sentences but are not for a researcher (media-worker.ts, estimate.ts).
      ["WORKER_UNAVAILABLE", "The media helper is not running.", "The media helper is not set up yet. Run `pnpm setup:py` once, then try again."],
      ["WORKER_UNAVAILABLE", "The media helper is not running.", "The media helper could not be started (spawn /opt/app/worker ENOENT)."],
      ["WORKER_UNAVAILABLE", "The media helper is not running.", "The media helper is not running, so nothing was downloaded. Restart the app and try again."],
      // PROJECT_LOCKED also carries code words (`locked`, `PROJECT_LOCKED`), so it is not on the list: its lead says it.
      ["PROJECT_LOCKED", "This project is locked. Its passphrase is needed.", "The project is locked. Unlock it, then try again."],
      ["PROJECT_LOCKED", "This project is locked. Its passphrase is needed.", "PROJECT_LOCKED"],
      ["CONFLICT", "That viewing copy was not recorded.", "ALREADY_RECORDED"],
    ];
    for (const [code, message, reason] of codes) {
      const shown = errorText(new ApiClientError(409, { code, message, reason }), "fallback");
      expect(shown).not.toContain(reason);
      expect(shown).toBe(errorText(new ApiClientError(409, { code, message }), "fallback"));
    }
  });

  it("R718: a reason is shown only for the codes on the list, decided by code, not by its shape", () => {
    expect(REASON_SHOWN_FOR).toEqual(["POLICY_DENIED"]);
    // A rule's sentence is shown whatever its first letter or script (the shape test is gone).
    for (const reason of ["capture of tiktok.com is not in the approved scope", "لا تسمح قواعد المشروع بذلك", "Run it again"]) {
      expect(errorText(new ApiClientError(403, { code: "POLICY_DENIED", message: "This project's rules do not allow that.", reason }), "fallback")).toBe(
        `The project's rules don't allow this. This project's rules do not allow that. ${reason}`,
      );
    }
  });

  it("a blank message counts as no message for every code (R718)", () => {
    expect(errorText(new ApiClientError(409, { code: "CONFLICT", message: "  " }), "fallback")).toBe("Something changed in the meantime.");
    expect(errorText(new ApiClientError(400, { code: "VALIDATION", message: " " }), "fallback")).toBe("fallback");
  });

  it("a reason that is a sentence for people is kept (a project's rule, a move's refusal)", () => {
    const rule = "Capture method browser is not enabled for this project";
    expect(errorText(new ApiClientError(403, { code: "POLICY_DENIED", message: "This project's rules do not allow that.", reason: rule }), "fallback")).toBe(
      `The project's rules don't allow this. This project's rules do not allow that. ${rule}`,
    );
    const move = "The destination folder is not empty; choose an empty folder";
    expect(errorText(new ApiClientError(403, { code: "POLICY_DENIED", message: "The library cannot be moved there.", reason: move }), "fallback")).toBe(
      `The project's rules don't allow this. The library cannot be moved there. ${move}`,
    );
  });

  // Every other code's lead as before: only UNAVAILABLE (reached, with a message) changed.
  it.each([
    ["POLICY_DENIED", "No.", "The project's rules don't allow this. No.", "The project's rules don't allow this."],
    ["READ_ONLY", "No.", "This library is read-only, so nothing was changed.", "This library is read-only, so nothing was changed."],
    // FR-795 (R759 ruling 6): a LIBRARY_OFFLINE with a message is said in the service's own words alone.
    ["LIBRARY_OFFLINE", "No.", "No.", "The library is offline, so nothing was changed. It reconnects when its drive returns."],
    ["LIBRARY_CLOSED", "No.", "No.", LIBRARY_CLOSED_TEXT],
    ["PROJECT_LOCKED", "No.", "This project is locked. Unlock it to continue.", "This project is locked. Unlock it to continue."],
    ["UNAVAILABLE", "No.", "No.", "The library service could not be reached."],
    ["RATE_LIMITED", "No.", "No.", "Too many attempts. Wait a moment, then try again."],
    ["CONFLICT", "No.", "Something changed in the meantime. No.", "Something changed in the meantime."],
    ["WORKER_UNAVAILABLE", "No.", "The media helper is not running yet. No.", "The media helper is not running yet."],
    ["VALIDATION", "No.", "No.", "fallback"],
    ["INTERNAL", "No.", "No.", "fallback"],
  ])("%s, answered with and without a message", (code, message, withMessage, without) => {
    expect(errorText(new ApiClientError(503, { code, message }), "fallback")).toBe(withMessage);
    expect(errorText(new ApiClientError(503, { code, message: "" }), "fallback")).toBe(without);
  });

  it("errorText: LIBRARY_OFFLINE with S6 says S6 alone; with 'No library is open.' says that alone; with no message, the lead (FR-795)", () => {
    expect(errorText(new ApiClientError(503, { code: "LIBRARY_OFFLINE", message: LIBRARY_FOLDER_GONE_TEXT, reason: "offline" }), "fallback")).toBe(LIBRARY_FOLDER_GONE_TEXT);
    expect(errorText(new ApiClientError(503, { code: "LIBRARY_OFFLINE", message: "No library is open." }), "fallback")).toBe("No library is open.");
    expect(errorText(new ApiClientError(503, { code: "LIBRARY_OFFLINE", message: " " }), "fallback")).toBe(
      "The library is offline, so nothing was changed. It reconnects when its drive returns.",
    );
  });

  it("anything that is not the service's error is the fallback", () => {
    expect(errorText(new Error("boom"), "fallback")).toBe("fallback");
  });
});
