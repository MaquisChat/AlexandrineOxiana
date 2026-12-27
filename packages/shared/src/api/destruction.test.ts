import { describe, expect, it } from "vitest";
import {
  CERTIFICATE_READING_TEXT,
  OLD_COPIES_DELETE_BY_HAND_TEXT,
  OLD_COPIES_DELETE_IN_APP_TEXT,
  OLD_COPIES_UNCHECKED_TEXT,
  backupsLineText,
  backupsReading,
  backupsStatusText,
  certificateReadingText,
  certificateStanding,
  destroyedParts,
  oldCopiesNoRecordText,
  oldCopiesPendingText,
} from "./destruction.js";

/** FR-770 (R704 3, 6): a certificate's backups line and its amendments, read in the sentences of `backupsStatusText`. */
const KNOWN = ["none", "pending", "unknown-pending", "deleted", "no-longer-present"] as const;

const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === "object") {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
};

describe("oldCopiesPendingText: an old copy with no place to name (FR-1152)", () => {
  const inApp = { movedOn: "2026-11-20", canDelete: true };
  const unknown = { movedOn: "2026-11-10", canDelete: false };

  it("the app can still delete it: said as with a place, never that this computer has no record of it", () => {
    expect(oldCopiesPendingText({ oldCopies: [inApp] })).toBe(OLD_COPIES_DELETE_IN_APP_TEXT);
    expect(oldCopiesPendingText({ oldCopies: [inApp], unchecked: true })).toBe(`${OLD_COPIES_UNCHECKED_TEXT} ${OLD_COPIES_DELETE_IN_APP_TEXT}`);
  });

  it("beside one the app cannot delete: only that one has no record, and by hand is said only for a folder that is named", () => {
    expect(oldCopiesPendingText({ oldCopies: [inApp, unknown] })).toBe(`${oldCopiesNoRecordText(["2026-11-10"])} ${OLD_COPIES_DELETE_IN_APP_TEXT}`);
    expect(oldCopiesPendingText({ oldCopies: [inApp, { ...unknown, place: "/Old" }] })).toBe(OLD_COPIES_DELETE_BY_HAND_TEXT);
  });
});

describe("backupsReading (FR-770)", () => {
  for (const status of KNOWN) {
    it(`says "${status}" at the destruction in its sentence, with the destruction's date`, () => {
      const lines = backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status } }, []);
      expect(lines).toEqual([{ at: "2026-12-02T10:15:00.000Z", text: backupsStatusText(status) }]);
      expect(lines[0]!.text).not.toContain(status === "none" ? ": none." : status);
    });

    it(`says an amendment's "${status}" in its sentence, with the amendment's date, after the destruction's line`, () => {
      const lines = backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status: "pending" } }, [{ verified: true, content: { at: "2026-12-03T08:00:00.000Z", backups: { status } } }]);
      expect(lines).toEqual([
        { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("pending") },
        { at: "2026-12-03T08:00:00.000Z", text: backupsStatusText(status) },
      ]);
    });
  }

  it("two amendments are read in the order they happened, after the line at the destruction", () => {
    const lines = backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status: "unknown-pending" } }, [
      { verified: true, content: { number: 1, at: "2026-12-02T10:15:01.000Z", backups: { status: "pending" } } },
      { verified: true, content: { number: 2, at: "2026-12-04T09:00:00.000Z", backups: { status: "no-longer-present" } } },
    ]);
    expect(lines.map((l) => [l.at, l.text])).toEqual([
      ["2026-12-02T10:15:00.000Z", backupsStatusText("unknown-pending")],
      ["2026-12-02T10:15:01.000Z", backupsStatusText("pending")],
      ["2026-12-04T09:00:00.000Z", backupsStatusText("no-longer-present")],
    ]);
  });

  it("a code this version does not know (a newer build's) is kept as itself beside the existing sentence, never dropped or guessed", () => {
    const lines = backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status: "archived-offsite" } }, [{ verified: true, content: { at: "2026-12-05T00:00:00.000Z", backups: { status: "toString" } } }]);
    expect(lines).toEqual([
      { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("archived-offsite"), unknownCode: "archived-offsite" },
      { at: "2026-12-05T00:00:00.000Z", text: backupsStatusText("toString"), unknownCode: "toString" },
    ]);
    expect(lines[0]!.text).toBe("Backups holding them: the app cannot tell how they stand.");
  });

  it("reads without changing what it is given (the codes stay in the file as written)", () => {
    const original = deepFreeze({ at: "2026-12-02T10:15:00.000Z", backups: { status: "pending", containing: ["Backups/a.zip"], deleted: [] } });
    const amendments = deepFreeze([{ verified: true, content: { at: "2026-12-02T10:15:00.000Z", backups: { status: "deleted" } } }]);
    const before = JSON.stringify([original, amendments]);
    expect(backupsReading(original, amendments)).toHaveLength(2);
    expect(JSON.stringify([original, amendments])).toBe(before);
  });

  it("an amendment whose file could not be read (no content) has no line; a line without a status or date is said as not known, with what the file holds instead", () => {
    expect(backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status: "pending" } }, [{ verified: true }, { verified: true, content: { backups: {} } }])).toEqual([
      { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("pending") },
      { text: backupsStatusText(""), unknownCode: "{}" },
    ]);
    expect(backupsReading(undefined, [])).toEqual([]);
  });
});

/** FR-807 (1): the stamp the screen passes is `eventInstant` of @ao/core (this package depends on nothing); its like, for these tests. */
const UTC = (at: string): string => `${at} UTC`;

describe("certificateReadingText (FR-770, R705): the plain-text reading that is copied", () => {
  it("says what was destroyed and when, the backups sentences with their dates in order, the file as the screen shows it, and the last line", () => {
    const text = certificateReadingText({
      certificateFile: "Projects/Field/retention/destruction-2026-12-02 1015.json",
      certificate: { at: "2026-12-02T10:15:00.000Z", actor: "Dr. Nadia حداد", assets: [{}, {}], backups: { status: "deleted" } },
      original: { at: "2026-12-02T10:15:00.000Z", actor: "Dr. Nadia حداد", assets: [{}, {}], backups: { status: "unknown-pending" } },
      verified: true,
      amendments: [
        { verified: true, content: { at: "2026-12-02T10:15:01.000Z", backups: { status: "pending" } } },
        { verified: true, content: { at: "2026-12-04T09:00:00.000Z", backups: { status: "kept-offsite" } } },
      ],
    }, UTC);
    expect(text).toBe(
      [
        "2 files destroyed on 2026-12-02T10:15:00.000Z UTC by Dr. Nadia حداد.",
        "2026-12-02T10:15:00.000Z UTC — Backups holding them: at least one listed backup that may still hold them is still there.",
        "2026-12-02T10:15:01.000Z UTC — Backups holding them: at least one listed backup is still to be removed; the app will try again.",
        "2026-12-04T09:00:00.000Z UTC — Backups holding them: the app cannot tell how they stand. (kept-offsite)",
        "Saved as Projects/Field/retention/destruction-2026-12-02 1015.json",
        "This certificate matches the project's audit log.",
        "This is a reading of the certificate, not the certificate itself.",
      ].join("\n"),
    );
    expect(text.split("\n").at(-1)).toBe(CERTIFICATE_READING_TEXT.notTheCertificate);
  });

  it("one file; the files' disagreement with the audit log is said before the last line; a certificate with no readable content keeps only its file and the last line", () => {
    expect(
      certificateReadingText({
        certificateFile: "Projects/Field/retention/destruction-2026-12-02 1015.json",
        certificate: { at: "2026-12-02T10:15:00.000Z", actor: "ana", assets: [{}], backups: { status: "none" } },
        verified: false,
        amendments: [],
        problem: "The destruction certificate \"destruction-2026-12-02 1015.json\" is not the file the audit log recorded at the destruction: it was changed afterwards.",
      }, UTC).split("\n"),
    ).toEqual([
      "1 file destroyed on 2026-12-02T10:15:00.000Z UTC by ana.",
      "2026-12-02T10:15:00.000Z UTC — Backups holding them: no listed backup held these files.",
      "Saved as Projects/Field/retention/destruction-2026-12-02 1015.json",
      "The destruction certificate \"destruction-2026-12-02 1015.json\" is not the file the audit log recorded at the destruction: it was changed afterwards.",
      "This is a reading of the certificate, not the certificate itself.",
    ]);
    expect(certificateReadingText({ certificateFile: "Projects/Field/retention/destruction-2026-12-02 1015.json", verified: false, amendments: [] }, UTC).split("\n")).toEqual([
      "Saved as Projects/Field/retention/destruction-2026-12-02 1015.json",
      "This certificate is not confirmed by the project's audit log. It may come from an older version of the app, or the file may have been put in the folder by hand.",
      "This is a reading of the certificate, not the certificate itself.",
    ]);
  });

  it("the destruction line is the screen's: its parts put together around the researcher's name", () => {
    expect(destroyedParts({ at: "2026-12-02T10:15:00.000Z", actor: "ana", assets: [{}, {}, {}] }, UTC)).toEqual({ before: "3 files destroyed on 2026-12-02T10:15:00.000Z UTC by ", actor: "ana", after: "." });
    expect(destroyedParts({ at: "2026-12-02T10:15:00.000Z", assets: [] }, UTC)).toBeUndefined();
    expect(backupsLineText({ at: "2026-12-02T10:15:00.000Z", text: "Backups holding them: the app cannot tell how they stand.", unknownCode: "x" }, UTC)).toBe(
      "2026-12-02T10:15:00.000Z UTC — Backups holding them: the app cannot tell how they stand. (x)",
    );
  });
});

describe("FR-770 fix round (R706)", () => {
  const AT = "2026-12-02T10:15:00.000Z";
  const VERIFIED = "This certificate matches the project's audit log.";
  const UNCONFIRMED =
    "This certificate is not confirmed by the project's audit log. It may come from an older version of the app, or the file may have been put in the folder by hand.";
  const INHERITED = "This certificate comes from the project this one was restored from.";

  it("I2: every certificate has exactly one line on its standing: confirmed, not confirmed, or the route's problem in its place", () => {
    expect(CERTIFICATE_READING_TEXT.verified).toBe(VERIFIED);
    expect(CERTIFICATE_READING_TEXT.unconfirmed).toBe(UNCONFIRMED);
    expect(certificateStanding({ verified: true })).toEqual({ kind: "verified", text: VERIFIED });
    expect(certificateStanding({ verified: false })).toEqual({ kind: "unconfirmed", text: UNCONFIRMED });
    expect(certificateStanding({ verified: false, problem: "The files disagree." })).toEqual({ kind: "problem", text: "The files disagree." });
    const read = (c: { verified: boolean; problem?: string }) => certificateReadingText({ certificateFile: "P/retention/destruction-2026-12-02 1015.json", amendments: [], ...c }, UTC).split("\n");
    expect(read({ verified: true })).toEqual(["Saved as P/retention/destruction-2026-12-02 1015.json", VERIFIED, CERTIFICATE_READING_TEXT.notTheCertificate]);
    expect(read({ verified: false })).toEqual(["Saved as P/retention/destruction-2026-12-02 1015.json", UNCONFIRMED, CERTIFICATE_READING_TEXT.notTheCertificate]);
    const problem = read({ verified: false, problem: "The files disagree." });
    expect(problem).toEqual(["Saved as P/retention/destruction-2026-12-02 1015.json", "The files disagree.", CERTIFICATE_READING_TEXT.notTheCertificate]);
  });

  it("R709: before any verification has answered (verified absent, no problem) there is no standing line, on the screen or in the copy", () => {
    expect(certificateStanding({})).toBeUndefined();
    const lines = certificateReadingText({ certificateFile: "P/retention/x.json", amendments: [] }, UTC).split("\n");
    expect(lines).toEqual(["Saved as P/retention/x.json", CERTIFICATE_READING_TEXT.notTheCertificate]);
    expect(certificateStanding({ problem: "The files disagree." })).toEqual({ kind: "problem", text: "The files disagree." });
  });

  it("I2: an amendment the route does not mark verified is never read out as a dated fact (as present() does)", () => {
    const original = { at: AT, backups: { status: "pending" } };
    expect(
      backupsReading(original, [
        { verified: false, content: { at: "2026-12-03T00:00:00.000Z", backups: { status: "deleted" } } },
        { verified: true, content: { at: "2026-12-04T00:00:00.000Z", backups: { status: "no-longer-present" } } },
      ]),
    ).toEqual([
      { at: AT, text: backupsStatusText("pending") },
      { at: "2026-12-04T00:00:00.000Z", text: backupsStatusText("no-longer-present") },
    ]);
    const text = certificateReadingText({
      certificateFile: "P/retention/x.json",
      original,
      verified: false,
      problem: "An amendment was changed afterwards.",
      amendments: [{ verified: false, content: { at: "2026-12-03T00:00:00.000Z", backups: { status: "deleted" } } }],
    }, UTC);
    expect(text).not.toContain("2026-12-03");
    expect(text).not.toContain(backupsStatusText("deleted"));
  });

  it("Minor 3: a status that is not a string, or an amendment with no backups status, is shown as its value (JSON text, kept short), never dropped", () => {
    const lines = backupsReading({ at: AT, backups: { status: { kept: "offsite", copies: 2 } } }, [
      { verified: true, content: { at: "2026-12-03T00:00:00.000Z", backups: { status: 7 } } },
      { verified: true, content: { at: "2026-12-04T00:00:00.000Z", oldCopies: { status: "deleted" } } },
      { verified: true, content: { at: "2026-12-05T00:00:00.000Z", backups: { status: "x".repeat(200) } } },
    ]);
    expect(lines[0]).toEqual({ at: AT, text: backupsStatusText(""), unknownCode: '{"kept":"offsite","copies":2}' });
    expect(lines[1]).toEqual({ at: "2026-12-03T00:00:00.000Z", text: backupsStatusText(""), unknownCode: "7" });
    // Not about backups at all: the amendment itself, kept short.
    expect(lines[2]!.text).toBe(backupsStatusText(""));
    expect(lines[2]!.unknownCode).toBe('{"at":"2026-12-04T00:00:00.000Z","oldCopies":{"status":"deleted"}}'.slice(0, 60) + "…");
    expect(lines[3]!.unknownCode).toBe(`${"x".repeat(60)}…`);
    expect(backupsLineText(lines[1]!, UTC)).toBe("2026-12-03T00:00:00.000Z UTC — Backups holding them: the app cannot tell how they stand. (7)");
  });

  it("Minor 6: a certificate that came with a restored project says so, on the screen's line and in the copied reading", () => {
    expect(CERTIFICATE_READING_TEXT.inherited).toBe(INHERITED);
    const text = certificateReadingText({
      certificateFile: "P/retention/x.json",
      certificate: { at: AT, actor: "ana", assets: [{}], backups: { status: "none" } },
      verified: true,
      inheritedFrom: "0190f0f0-0000-7000-8000-000000000009",
      amendments: [],
    }, UTC).split("\n");
    expect(text).toEqual([
      `1 file destroyed on ${AT} UTC by ana.`,
      INHERITED,
      `${AT} UTC — ${backupsStatusText("none")}`,
      "Saved as P/retention/x.json",
      VERIFIED,
      CERTIFICATE_READING_TEXT.notTheCertificate,
    ]);
    expect(text.join("\n")).not.toContain("0190f0f0-0000-7000-8000-000000000009");
  });
});

describe("FR-807 (1), decision 37 (c): a certificate's times are written by the stamp the caller gives", () => {
  const mark = (at: string): string => `[${at}]`;
  const certificate = { at: "2026-12-02T10:15:00.000Z", actor: "2026-12-02T10:15:00.000Z", assets: [{}, {}], backups: { status: "pending" } };
  const entry = {
    certificateFile: "P/retention/destruction-2026-12-02T10:15:00.000Z.json",
    certificate,
    original: certificate,
    verified: false,
    problem: "Changed after 2026-12-02T10:15:00.000Z.",
    inheritedFrom: "0190f0f0-0000-7000-8000-000000000009",
    amendments: [{ verified: true, content: { at: "2026-12-04T09:00:00.000Z", backups: { status: "2026-12-05T00:00:00.000Z" } } }],
  };

  it("every time goes through it, and nothing else does: not the actor, the file, the problem or an unknown code, even where they look like a time", () => {
    const seen: string[] = [];
    const text = certificateReadingText(entry, (at) => (seen.push(at), mark(at)));
    expect(text.split("\n")).toEqual([
      "2 files destroyed on [2026-12-02T10:15:00.000Z] by 2026-12-02T10:15:00.000Z.",
      "This certificate comes from the project this one was restored from.",
      `[2026-12-02T10:15:00.000Z] — ${backupsStatusText("pending")}`,
      `[2026-12-04T09:00:00.000Z] — ${backupsStatusText("")} (2026-12-05T00:00:00.000Z)`,
      "Saved as P/retention/destruction-2026-12-02T10:15:00.000Z.json",
      "Changed after 2026-12-02T10:15:00.000Z.",
      CERTIFICATE_READING_TEXT.notTheCertificate,
    ]);
    expect(seen).toEqual(["2026-12-02T10:15:00.000Z", "2026-12-02T10:15:00.000Z", "2026-12-04T09:00:00.000Z"]);
  });

  it("the word belongs to the part before the researcher's name, right after the time", () => {
    expect(destroyedParts(certificate, mark)).toEqual({ before: "2 files destroyed on [2026-12-02T10:15:00.000Z] by ", actor: "2026-12-02T10:15:00.000Z", after: "." });
    expect(destroyedParts({ ...certificate, assets: [{}] }, UTC)!.before).toBe("1 file destroyed on 2026-12-02T10:15:00.000Z UTC by ");
  });

  it("a backups line with no time calls no stamp and starts with its sentence", () => {
    const seen: string[] = [];
    expect(backupsLineText({ text: backupsStatusText("none") }, (at) => (seen.push(at), mark(at)))).toBe(backupsStatusText("none"));
    expect(backupsLineText({ at: "", text: backupsStatusText("none") }, (at) => (seen.push(at), mark(at)))).toBe(backupsStatusText("none"));
    expect(seen).toEqual([]);
    expect(backupsLineText({ at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("none"), unknownCode: "x" }, mark)).toBe(`[2026-12-02T10:15:00.000Z] — ${backupsStatusText("none")} (x)`);
  });

  it("the stamp is required: each function names it as its second parameter", () => {
    expect(destroyedParts.length).toBe(2);
    expect(backupsLineText.length).toBe(2);
    expect(certificateReadingText.length).toBe(2);
  });

  it("what the stamp returns is written as returned (a text it leaves alone stays as the file has it)", () => {
    const asIs = (at: string): string => at;
    expect(destroyedParts({ at: "last Tuesday", actor: "ana", assets: [{}] }, asIs)!.before).toBe("1 file destroyed on last Tuesday by ");
    expect(backupsLineText({ at: "last Tuesday", text: backupsStatusText("none") }, asIs)).toBe(`last Tuesday — ${backupsStatusText("none")}`);
  });
});
