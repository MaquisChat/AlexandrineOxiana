import { describe, expect, expectTypeOf, it } from "vitest";
import {
  cleanPageCaptureResult, PAGE_CAPTURE_TEXT,
  type CaptureProgressEvent, type PageCaptureRequest, type PageCaptureResult, type PageCaptureStart, type PageCaptureStatus,
} from "../index.js";

const sourceId = "01939dad-7fa1-79c3-bae5-4e8ff23e9310";
const saved = { sourceId, parts: ["picture", "pdf"], status: 403, notes: ["error-status"], htmlNote: "refused" };
const privateText = "https://example.invalid/?token=private";

describe("page captures on the desktop service boundary", () => {
  it("a running and a finished capture use the same fields in GET and capture.progress", () => {
    const request: PageCaptureRequest = { url: privateText, legalBasis: "private" };
    const start: PageCaptureStart = { captureId: "capture" };
    const status: PageCaptureStatus = {
      running: { ...start, phase: "opening" },
      last: { ...start, ...cleanPageCaptureResult({ ...saved, ...request }) },
    };
    const events: CaptureProgressEvent[] = [
      { kind: "page", projectId: "project", ...status.running!, finished: false },
      { kind: "page", projectId: "project", ...status.last!, phase: "saving", finished: true },
    ];
    expect(events).toStrictEqual([
      { kind: "page", projectId: "project", ...start, phase: "opening", finished: false },
      { kind: "page", projectId: "project", ...start, phase: "saving", finished: true, ...saved },
    ]);
  });

  it("returns a fresh copy of just the persisted parts and safe metadata", () => {
    const input = {
      ...saved, parts: [...saved.parts], notes: [...saved.notes], requestedUrl: privateText, finalUrl: privateText,
      title: privateText, reason: privateText, captureId: privateText, projectId: privateText, toJSON: () => privateText,
    };
    const clean = cleanPageCaptureResult(input);
    input.parts.push("html");
    input.notes.push(privateText);
    expect(clean).toStrictEqual(saved);
    expect(JSON.stringify(clean)).not.toContain("private");
  });

  it("keeps each possible partial save and never claims HTML was both saved and refused", () => {
    for (const parts of [["picture"], ["pdf"], ["html"], ["picture", "html"], ["pdf", "html"], ["picture", "pdf", "html"]]) {
      expect(cleanPageCaptureResult({ ...saved, parts })).toStrictEqual({
        sourceId, parts, status: 403, notes: ["error-status"], ...(parts.includes("html") ? {} : { htmlNote: "refused" }),
      });
    }
  });

  it("admits only known note codes once, without interpreting ambiguous cutoffs", () => {
    const notes = [
      "still-loading", "data-limit", "parts-refused", "error-status", "picture-cut", "pdf-cut", "looks-blocked",
      "picture-too-large", "pdf-too-large", "html-too-large",
    ];
    const dirty = [...notes, privateText, "data-limit", { note: privateText }, ["still-loading"]];
    expect(cleanPageCaptureResult({ ...saved, notes: dirty, htmlNote: privateText })).toStrictEqual({
      sourceId, parts: saved.parts, status: 403, notes,
    });
  });

  it("rejects malformed or empty saves and source ids other than canonical UUIDv7", () => {
    for (const input of [
      undefined, null, 1, true, "", [], {}, Object.create(saved), { ...saved, sourceId: privateText },
      { ...saved, sourceId: sourceId.toUpperCase() }, { ...saved, sourceId: sourceId.replace("-79c3", "-49c3") },
      { ...saved, sourceId: [sourceId] }, { ...saved, parts: [] }, { ...saved, parts: [privateText] },
      { ...saved, parts: "picture" }, { ...saved, parts: ["picture", privateText] }, { ...saved, parts: ["pdf", "pdf"] },
      { ...saved, end: "stopped" }, { ...saved, get parts() { throw Error(privateText); } },
    ]) expect(cleanPageCaptureResult(input)).toStrictEqual({ end: "failed" });
  });

  it("recognizes all ends, dropping private errors, pasted input and untrusted reasons", () => {
    expectTypeOf<Extract<PageCaptureResult, { end: string }>>().not.toHaveProperty("reason");
    for (const end of [
      "private-address", "port", "no-answer", "budget", "memory", "download", "crashed", "start-failed",
      "stopped", "locked", "closed", "no-parts", "platform", "denied", "failed",
    ]) {
      expect(cleanPageCaptureResult({ end, detail: privateText, message: privateText, reason: privateText }))
        .toStrictEqual({ end });
    }
    for (const end of [privateText, "constructor", ["stopped"], 1, null]) {
      expect(cleanPageCaptureResult({ end })).toStrictEqual({ end: "failed" });
    }
  });

  it("preserves a save without valid display metadata, including a nonstandard three-digit status when known", () => {
    for (const status of [100, 200, 404, 599, 600, 999]) {
      expect(cleanPageCaptureResult({ ...saved, status })).toStrictEqual({ ...saved, status });
    }
    for (const status of [undefined, 99, 1000, 400.5, "403", NaN, Infinity, privateText]) {
      expect(cleanPageCaptureResult({ sourceId, parts: ["pdf"], status, notes: privateText }))
        .toStrictEqual({ sourceId, parts: ["pdf"], notes: [] });
    }
    expect(cleanPageCaptureResult({ sourceId, parts: ["pdf"] })).toStrictEqual({ sourceId, parts: ["pdf"], notes: [] });
  });

  it("keeps a browser startup code only on a failed start", () => {
    for (const detail of ["quarantined", "killed", "wrong-arch", "not-executable", "no-answer", "crashed"]) {
      expect(cleanPageCaptureResult({ end: "start-failed", detail })).toStrictEqual({ end: "start-failed", detail });
      expect(cleanPageCaptureResult({ end: "denied", detail })).toStrictEqual({ end: "denied" });
    }
  });

  it("uses the approved address, platform, busy and persisted-part sentences", () => {
    expect(PAGE_CAPTURE_TEXT).toMatchObject({
      address: "Paste the address of a web page.",
      invalid: "This is not a web address. It must start with https:// or http://.",
      credentials: "This link contains a user name or password. Remove it from the link (the part before @), then capture.",
      platform: "This is a YouTube, Instagram or TikTok address. Capture it under “Capture links” or “Capture profile” above, which save the post with its details.",
      busy: "Another page is being saved. Wait until it has finished, then try again.",
      picture: "Picture saved.", pdf: "PDF saved.", html: "Page HTML saved.",
      none: "The page was not saved. No part of it could be kept.",
    });
  });
});
