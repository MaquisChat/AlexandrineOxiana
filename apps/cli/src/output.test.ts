import { describe, expect, it } from "vitest";
import { createOut, itemLines, itemView, profileLines, safeUrl, visible } from "./output.js";
import { vi } from "vitest";
import { HELD_SECRET_NOTE } from "@ao/core";
import { noteHeldSecret, plainReason } from "@ao/library";

describe("the command line prints the cleaned address (R379, WB1 M7)", () => {
  it("no user name, password, secret parameter, tracking parameter or fragment; the rest stays", () => {
    const url = "https://ana:hunter2@portal.example.org/case/7?id=7&access_token=SECRETTOKEN&sessionid=SESS&utm_source=x#frag";
    expect(safeUrl(url)).toBe("https://portal.example.org/case/7?id=7");
    const v = itemView({ url, status: "failed", reason: "This link is not a YouTube, Instagram or TikTok post." } as never);
    const printed = JSON.stringify(v) + itemLines(v).join("\n");
    for (const bad of ["ana", "hunter2", "SECRETTOKEN", "SESS", "utm_", "frag"]) expect(printed, bad).not.toContain(bad);
    expect(v.url).toBe("https://portal.example.org/case/7?id=7");
  });
});

describe("an address of another scheme is printed without its user information (R415 e, FR-A11 review 2 M4)", () => {
  it("the --json document's item holds no user name or password; plain text is printed as given", () => {
    const v = itemView({ url: "ftp://ana:hunter2@files.example.org/x", status: "failed", reason: "This link is not a YouTube, Instagram or TikTok post." } as never);
    const doc = JSON.stringify({ items: [v] }, null, 2);
    expect(doc).not.toMatch(/ana|hunter2/);
    expect(v.url).toBe("ftp://files.example.org/x");
    expect(safeUrl("sftp://ana:hunter2@host/a")).toBe("sftp://host/a");
    expect(safeUrl("plain words")).toBe("plain words");
    expect(safeUrl("mailto:ana@example.org")).toBe("mailto:ana@example.org");
  });
});

describe("a profile run's possible edits that could not be checked are counted (FR-106)", () => {
  const base = { status: "completed" as const, listComplete: true, created: 0, duplicates: 0, incomplete: 0, failed: 0, newlyUnavailable: 0, reappeared: 0, edited: 0, items: [] };
  it("said when there are some, with what to do; nothing when there are none", () => {
    expect(profileLines({ ...base, editsNotChecked: 2 })).toContain("  2 possible edits could not be checked. Capture the profile again later to check them.");
    expect(profileLines({ ...base, editsNotChecked: 0 }).join("\n")).not.toContain("not checked");
  });
});

describe("FR-1035: a profile run whose list was not whole", () => {
  it("says that removed posts were not checked only when none was noticed", () => {
    const base = { status: "completed" as const, listComplete: false, created: 0, duplicates: 0, incomplete: 0, failed: 0, reappeared: 0, edited: 0, editsNotChecked: 0, items: [] };
    const NOT_CHECKED = "  The list was filtered or cut short, so removed posts were not checked.";
    const LIST = plainReason("LIST_INCOMPLETE");
    expect(profileLines({ ...base, newlyUnavailable: 0 })).toContain(NOT_CHECKED);
    const some = profileLines({ ...base, newlyUnavailable: 1 });
    expect(some).not.toContain(NOT_CHECKED);
    expect(some).toContain(`  ${LIST}`);
    // Said once when it is the run's own reason already.
    expect(profileLines({ ...base, newlyUnavailable: 1, errorCode: "LIST_INCOMPLETE", reason: LIST }).filter((l) => l.includes(LIST))).toHaveLength(1);
  });
});

describe("FR-651: text from outside is shown, never sent raw to the terminal", () => {
  const NAME = "evil\x1b[2J\n\u202Ename\u009b\x7f\t.pdf";
  it("visible(): C0, DEL, C1, ESC, newline and direction controls become visible escapes; ordinary text stays", () => {
    expect(visible(NAME)).toBe("evil\\x1B[2J\\n\\u202Ename\\x9B\\x7F\\t.pdf");
    expect(visible("Okafor – Feeding the City (2024) é ü 中文")).toBe("Okafor – Feeding the City (2024) é ü 中文");
    for (const c of ["\u061c", "\u200e", "\u200f", "\u202a", "\u202d", "\u2066", "\u2069", "\u2028", "\r", "\x00"]) expect(visible(c)).toMatch(/^\\/u);
  });

  it("every line the tool writes (text, progress, JSON) carries no raw control or direction character but its own line breaks, and the JSON still reads back the same", () => {
    const written: string[] = [];
    const so = vi.spyOn(process.stdout, "write").mockImplementation((t) => (written.push(String(t)), true));
    const se = vi.spyOn(process.stderr, "write").mockImplementation((t) => (written.push(String(t)), true));
    try {
      createOut(false).line(`failed  ${NAME}`);
      createOut(false).progress(`note ${NAME}`);
      createOut(true).data({ item: NAME });
    } finally {
      so.mockRestore();
      se.mockRestore();
    }
    for (const w of written) expect(w).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u);
    expect(written[0]).toBe("failed  evil\\x1B[2J\n\\u202Ename\\x9B\\x7F\\t.pdf\n");
    expect(JSON.parse(written[2]!)).toEqual({ item: NAME });
  });

  it("a captured item's title, folder, address and reason are shown with the same escapes (newline included)", () => {
    const lines = itemLines({ url: `not a link ${NAME}`, status: "failed", folder: `Projects/P/Sources/${NAME}`, title: NAME, reason: `quoted ${NAME}` });
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(l).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/u);
    expect(itemLines({ url: `not a link ${NAME}`, status: "failed" })).toEqual(["failed      not a link evil\\x1B[2J\\n\\u202Ename\\x9B\\x7F\\t.pdf"]);
  });
});

describe("FR-665: a capture whose address held a secret the app does not keep", () => {
  it("prints the failure's sentence followed by why; the address printed holds nothing of the secret", () => {
    const SECRET = "SeCrEtVaLuE0123456789abcdefXYZ";
    const url = `https://ana:hunter2pass@www.youtube.com/watch?v=aoTest00001&access_token=${SECRET}`;
    const o = noteHeldSecret({ url, status: "failed" as const, errorCode: "LOGIN_REQUIRED", reason: plainReason("LOGIN_REQUIRED") }, true);
    const v = itemView(o);
    const printed = itemLines(v).join("\n");
    expect(printed).toContain(`--cookies-from-browser <browser> (chrome, firefox, safari, edge or brave). ${HELD_SECRET_NOTE}`);
    for (const bad of [SECRET, "hunter2pass"]) expect(printed + JSON.stringify(v)).not.toContain(bad);
    // Nothing held: the sentence alone.
    expect(itemLines(itemView(noteHeldSecret({ url, status: "failed" as const, errorCode: "LOGIN_REQUIRED", reason: plainReason("LOGIN_REQUIRED") }, false))).join("\n")).not.toContain(HELD_SECRET_NOTE);
  });
});
