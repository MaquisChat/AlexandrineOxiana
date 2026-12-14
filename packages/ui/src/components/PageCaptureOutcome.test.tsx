import { PAGE_CAPTURE_TEXT, PAGE_TRIAL_ERRORS, type PageCaptureEnd, type PageCaptureOutcome } from "@ao/shared";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { PAGE_READ_TEXT, PageCaptureOutcomeView } from "./PageCaptureOutcome";

const projectId = "project-1";
const captureId = "capture-1";
const sourceId = "018f8283-b8a7-7dba-88e5-3f146d00bc28";
const savedText = PAGE_CAPTURE_TEXT;

function show(result: Omit<Extract<PageCaptureOutcome, { sourceId: string }>, "captureId" | "sourceId">) {
  return render(<PageCaptureOutcomeView outcome={{ captureId, sourceId, ...result }} projectId={projectId} />);
}

it("lists all committed parts without making a claim about extracted text", () => {
  show({ parts: ["html", "pdf", "picture"], notes: [] });

  expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
    "Picture saved.", "PDF saved.", "Page HTML saved.",
  ]);
  expect(screen.queryByText(savedText.saved)).toBeNull();
  expect(screen.getByRole("link", { name: "Show it in the library" }).getAttribute("href"))
    .toBe(`/?project=${projectId}&source=${sourceId}`);
});

it("shows a partial capture and each supported note on its own line", () => {
  show({
    parts: ["picture"], status: 403, htmlNote: "refused",
    notes: ["picture-cut", "pdf-cut", "parts-refused", "data-limit", "still-loading", "pdf-too-large", "error-status", "looks-blocked"],
  });

  const lines = screen.getAllByRole("listitem").map(item => item.textContent);
  expect(lines).toEqual([
    "Picture saved.", savedText.pictureCut, "Some parts of the page were blocked.",
    "The page reached a loading limit.", "The page was still loading after 30 seconds.",
    savedText.errorStatus.replace("{status}", "403"), savedText.looksBlocked,
  ]);
  expect(screen.getByRole("link", { name: "use the browser extension" }).getAttribute("href")).toBe("/settings/extension");
  expect(screen.getByRole("link", { name: savedText.show })).toBeTruthy();
});

it("does not infer a response status or saved text from a note", () => {
  show({ parts: ["html", "pdf"], notes: ["error-status", "picture-too-large", "pdf-cut", "html-too-large"] });

  expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
    "PDF saved.", "Page HTML saved.", savedText.pdfCut,
  ]);
});

const endMessages = {
  "private-address": savedText.privateAddress,
  port: savedText.port,
  "no-answer": "The app could not open the page. Try again later.",
  budget: savedText.budget,
  memory: savedText.memory,
  download: savedText.download,
  crashed: savedText.crashed,
  "start-failed": "The app could not open the page. Try again later.",
  stopped: savedText.stopped,
  locked: savedText.locked,
  closed: savedText.closed,
  "no-parts": "The page was not saved. No part of it could be kept.",
  platform: savedText.platform,
  denied: "The project's rules don't allow this.",
  failed: "The app could not confirm whether the page was saved. Check the library before trying again.",
} satisfies Record<PageCaptureEnd, string>;

it.each(Object.entries(endMessages) as [PageCaptureEnd, string][])("says only the supported end message for %s", (end, message) => {
  render(<PageCaptureOutcomeView outcome={{ captureId, end }} projectId={projectId} />);

  expect(screen.getByRole("alert").textContent).toBe(message);
  expect(screen.queryByRole("link")).toBeNull();
});

it.each(["killed", "wrong-arch", "not-executable", "no-answer"] as const)("uses the approved diagnosis for a browser start failure of %s", detail => {
  render(<PageCaptureOutcomeView outcome={{ captureId, end: "start-failed", detail }} projectId={projectId} />);

  expect(screen.getByRole("alert").textContent).toBe(savedText.startFailed.replace("{one of P9–P12}", PAGE_TRIAL_ERRORS[detail]));
});

it.each(["quarantined", "crashed"] as const)("does not use trial-specific words for a browser start failure of %s", detail => {
  render(<PageCaptureOutcomeView outcome={{ captureId, end: "start-failed", detail }} projectId={projectId} />);

  expect(screen.getByRole("alert").textContent).toBe(endMessages["start-failed"]);
});

it("does not present private fields including a title containing markup or a raw policy reason", () => {
  const title = '<img src=x onerror="alert(1)">';
  const reason = "private reason";
  const extra = { title, reason, url: "https://example.invalid/?private=value" };
  const { container, rerender } = render(
    <PageCaptureOutcomeView outcome={{ captureId, sourceId, parts: ["html"], notes: [], ...extra }} projectId={projectId} />,
  );

  expect(screen.queryByRole("img")).toBeNull();
  expect(container.textContent).toBe(`${savedText.html}${savedText.show}`);
  rerender(<PageCaptureOutcomeView outcome={{ captureId, end: "denied", ...extra }} projectId={projectId} />);
  expect(container.textContent).toBe(endMessages.denied);
});

it("shares the five approved evidence-dependent sentences with the form", () => {
  expect(PAGE_READ_TEXT).toEqual({
    blocked: "Some parts of the page were blocked.",
    limit: "The page reached a loading limit.",
    loading: "The page was still loading after 30 seconds.",
    openFailed: endMessages["no-answer"],
    unknown: endMessages.failed,
  });
});
