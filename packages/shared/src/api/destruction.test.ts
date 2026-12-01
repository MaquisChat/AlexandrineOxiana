import { describe, expect, it } from "vitest";
import { CERTIFICATE_READING_TEXT, backupsLineText, backupsReading, backupsStatusText, certificateReadingText, destroyedParts } from "./destruction.js";

/** FR-770 (R704 3, 6): a certificate's backups line and its amendments, read in the sentences of `backupsStatusText`. */
const KNOWN = ["none", "pending", "unknown-pending", "deleted", "no-longer-present"] as const;

const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === "object") {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
};

describe("backupsReading (FR-770)", () => {
  for (const status of KNOWN) {
    it(`says "${status}" at the destruction in its sentence, with the destruction's date`, () => {
      const lines = backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status } }, []);
      expect(lines).toEqual([{ at: "2026-12-02T10:15:00.000Z", text: backupsStatusText(status) }]);
      expect(lines[0]!.text).not.toContain(status === "none" ? ": none." : status);
    });

    it(`says an amendment's "${status}" in its sentence, with the amendment's date, after the destruction's line`, () => {
      const lines = backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status: "pending" } }, [{ content: { at: "2026-12-03T08:00:00.000Z", backups: { status } } }]);
      expect(lines).toEqual([
        { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("pending") },
        { at: "2026-12-03T08:00:00.000Z", text: backupsStatusText(status) },
      ]);
    });
  }

  it("two amendments are read in the order they happened, after the line at the destruction", () => {
    const lines = backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status: "unknown-pending" } }, [
      { content: { number: 1, at: "2026-12-02T10:15:01.000Z", backups: { status: "pending" } } },
      { content: { number: 2, at: "2026-12-04T09:00:00.000Z", backups: { status: "no-longer-present" } } },
    ]);
    expect(lines.map((l) => [l.at, l.text])).toEqual([
      ["2026-12-02T10:15:00.000Z", backupsStatusText("unknown-pending")],
      ["2026-12-02T10:15:01.000Z", backupsStatusText("pending")],
      ["2026-12-04T09:00:00.000Z", backupsStatusText("no-longer-present")],
    ]);
  });

  it("a code this version does not know (a newer build's) is kept as itself beside the existing sentence, never dropped or guessed", () => {
    const lines = backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status: "archived-offsite" } }, [{ content: { at: "2026-12-05T00:00:00.000Z", backups: { status: "toString" } } }]);
    expect(lines).toEqual([
      { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("archived-offsite"), unknownCode: "archived-offsite" },
      { at: "2026-12-05T00:00:00.000Z", text: backupsStatusText("toString"), unknownCode: "toString" },
    ]);
    expect(lines[0]!.text).toBe("Backups holding them: the app cannot tell how they stand.");
  });

  it("reads without changing what it is given (the codes stay in the file as written)", () => {
    const original = deepFreeze({ at: "2026-12-02T10:15:00.000Z", backups: { status: "pending", containing: ["Backups/a.zip"], deleted: [] } });
    const amendments = deepFreeze([{ content: { at: "2026-12-02T10:15:00.000Z", backups: { status: "deleted" } } }]);
    const before = JSON.stringify([original, amendments]);
    expect(backupsReading(original, amendments)).toHaveLength(2);
    expect(JSON.stringify([original, amendments])).toBe(before);
  });

  it("an amendment whose file could not be read (no content) has no line; a line without a status or date is said as not known", () => {
    expect(backupsReading({ at: "2026-12-02T10:15:00.000Z", backups: { status: "pending" } }, [{}, { content: { backups: {} } }])).toEqual([
      { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("pending") },
      { text: backupsStatusText("") },
    ]);
    expect(backupsReading(undefined, [])).toEqual([]);
  });
});

describe("certificateReadingText (FR-770, R705): the plain-text reading that is copied", () => {
  it("says what was destroyed and when, the backups sentences with their dates in order, the file as the screen shows it, and the last line", () => {
    const text = certificateReadingText({
      certificateFile: "Projects/Field/retention/destruction-2026-12-02 1015.json",
      certificate: { at: "2026-12-02T10:15:00.000Z", actor: "Dr. Nadia حداد", assets: [{}, {}], backups: { status: "deleted" } },
      original: { at: "2026-12-02T10:15:00.000Z", actor: "Dr. Nadia حداد", assets: [{}, {}], backups: { status: "unknown-pending" } },
      amendments: [
        { content: { at: "2026-12-02T10:15:01.000Z", backups: { status: "pending" } } },
        { content: { at: "2026-12-04T09:00:00.000Z", backups: { status: "kept-offsite" } } },
      ],
    });
    expect(text).toBe(
      [
        "2 files destroyed on 2026-12-02T10:15:00.000Z by Dr. Nadia حداد.",
        "2026-12-02T10:15:00.000Z — Backups holding them: at least one listed backup that may still hold them is still there.",
        "2026-12-02T10:15:01.000Z — Backups holding them: at least one listed backup is still to be removed; the app will try again.",
        "2026-12-04T09:00:00.000Z — Backups holding them: the app cannot tell how they stand. (kept-offsite)",
        "Saved as Projects/Field/retention/destruction-2026-12-02 1015.json",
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
        amendments: [],
        problem: "The destruction certificate \"destruction-2026-12-02 1015.json\" is not the file the audit log recorded at the destruction: it was changed afterwards.",
      }).split("\n"),
    ).toEqual([
      "1 file destroyed on 2026-12-02T10:15:00.000Z by ana.",
      "2026-12-02T10:15:00.000Z — Backups holding them: no listed backup held these files.",
      "Saved as Projects/Field/retention/destruction-2026-12-02 1015.json",
      "The destruction certificate \"destruction-2026-12-02 1015.json\" is not the file the audit log recorded at the destruction: it was changed afterwards.",
      "This is a reading of the certificate, not the certificate itself.",
    ]);
    expect(certificateReadingText({ certificateFile: "Projects/Field/retention/destruction-2026-12-02 1015.json", amendments: [] }).split("\n")).toEqual([
      "Saved as Projects/Field/retention/destruction-2026-12-02 1015.json",
      "This is a reading of the certificate, not the certificate itself.",
    ]);
  });

  it("the destruction line is the screen's: its parts put together around the researcher's name", () => {
    expect(destroyedParts({ at: "2026-12-02T10:15:00.000Z", actor: "ana", assets: [{}, {}, {}] })).toEqual({ before: "3 files destroyed on 2026-12-02T10:15:00.000Z by ", actor: "ana", after: "." });
    expect(destroyedParts({ at: "2026-12-02T10:15:00.000Z", assets: [] })).toBeUndefined();
    expect(backupsLineText({ at: "2026-12-02T10:15:00.000Z", text: "Backups holding them: the app cannot tell how they stand.", unknownCode: "x" })).toBe(
      "2026-12-02T10:15:00.000Z — Backups holding them: the app cannot tell how they stand. (x)",
    );
  });
});
