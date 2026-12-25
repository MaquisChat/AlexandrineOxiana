/**
 * FR-966. The sentence a caller is given when only an export's "finished" audit entry could not be written is exported
 * from the package's entry (index.ts) by name, for a bibliography, a reference export and a whole-project export alike.
 */
import { describe, expect, it } from "vitest";
import * as entry from "../index.js";

describe("FR-966: the sentences of an export whose finished entry failed, from the package's entry", () => {
  it.each([
    { name: "BIBLIOGRAPHY_UNFINISHED_NOTE", sentence: "The bibliography was saved, but the audit log shows only that the save was started." },
    { name: "REFMAN_UNFINISHED_NOTE", sentence: "The references were exported, but the audit log shows only that the export was started." },
    { name: "PROJECT_EXPORT_UNFINISHED_NOTE", sentence: "The project was exported, but the audit log shows only that the export was started." },
  ] as const)("$name is there, word for word", ({ name, sentence }) => {
    expect(entry[name]).toBe(sentence);
  });
});
