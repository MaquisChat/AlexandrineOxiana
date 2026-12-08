/**
 * FR-832 (Rulings R859 1, R864 2 and 4): `goesWithDestroyed`, the one rule of what goes with destroyed originals, on its
 * own (a pure function: no library). Of one source's assets: the originals, their viewing proxies always, with "include
 * derived files" every other derived file of them, and what derives from those in turn. A linked derived file (it
 * lives outside the library) is never returned, but the walk passes through it: what derives from it inside the
 * library is taken by the same rule as any other derived file. A destroyed file is never returned.
 */
import { describe, expect, it } from "vitest";
import type { Asset } from "@ao/core";
import { goesWithDestroyed } from "./destroy.js";

const SHA = "0".repeat(64);

function original(id: string): Asset {
  return { id, sourceId: "s", role: "original", kind: "pdf", path: `p/${id}.pdf`, encrypted: false, sha256: SHA, bytes: 1, mime: "application/pdf" } as Asset;
}

function derived(id: string, kind: string, parents: string[], extra: Partial<Asset> = {}): Asset {
  return {
    id,
    sourceId: "s",
    role: "derived",
    kind,
    path: `p/${id}.txt`,
    encrypted: false,
    sha256: SHA,
    bytes: 1,
    mime: "text/plain",
    derivation: { parents, operation: kind, provider: "test", ranAt: "local", params: {}, at: "2026-11-10T09:30:00.000Z", triggeredBy: "tester" },
    ...extra,
  } as Asset;
}

const linkedTo = { linked: { absolutePath: "/elsewhere/x.txt", libraryRelativePath: "../elsewhere/x.txt" } } as Partial<Asset>;
const sorted = (s: Set<string>) => [...s].sort();
const rule = (assets: Asset[], originals: string[], includeDerived: boolean) => sorted(goesWithDestroyed(assets, new Set(originals), includeDerived));

describe("goesWithDestroyed: the one rule (R859 1)", () => {
  it("a derived file with two parents, one a destroyed original and one kept, is taken", () => {
    const assets = [original("A"), original("B"), derived("ab", "ocr-text", ["A", "B"]), derived("abp", "proxy", ["B", "A"])];
    expect(rule(assets, ["A"], true)).toEqual(["A", "ab", "abp"]);
    expect(rule(assets, ["A"], false)).toEqual(["A", "abp"]);
  });

  it("a child that stands before its parent in the list is taken (the walk runs to its end, not one pass)", () => {
    const assets = [derived("grandchild", "translation", ["child"]), derived("child", "transcript", ["A"]), original("A")];
    expect(rule(assets, ["A"], true)).toEqual(["A", "child", "grandchild"]);
    // Three levels, each standing before its parent.
    const deep = [derived("d3", "x", ["d2"]), derived("d2", "x", ["d1"]), derived("d1", "x", ["A"]), original("A")];
    expect(rule(deep, ["A"], true)).toEqual(["A", "d1", "d2", "d3"]);
    // A proxy of a proxy, the child first, without "include derived".
    expect(rule([derived("pp", "proxy", ["p"]), derived("p", "proxy", ["A"]), original("A")], ["A"], false)).toEqual(["A", "p", "pp"]);
  });

  it("a parent that names itself or points forward to its own child ends, and takes nothing it should not", () => {
    const assets = [original("A"), derived("self", "x", ["self"]), derived("loop1", "x", ["loop2"]), derived("loop2", "x", ["loop1"]), derived("fwd", "x", ["later"]), derived("later", "x", ["fwd", "A"])];
    expect(rule(assets, ["A"], true)).toEqual(["A", "fwd", "later"]);
  });

  it("without include derived: the proxies only (and proxies of those); with it: every derived file and what derives from them", () => {
    const assets = [
      original("A"),
      original("B"),
      derived("pA", "proxy", ["A"]),
      derived("tA", "ocr-text", ["A"]),
      derived("ttA", "translation", ["tA"]),
      derived("ptA", "proxy", ["tA"]),
      derived("ppA", "proxy", ["pA"]),
      derived("tB", "ocr-text", ["B"]),
      derived("pB", "proxy", ["B"]),
    ];
    expect(rule(assets, ["A"], false)).toEqual(["A", "pA", "ppA"]);
    expect(rule(assets, ["A"], true)).toEqual(["A", "pA", "ppA", "ptA", "tA", "ttA"]);
    expect(rule(assets, ["A", "B"], false)).toEqual(["A", "B", "pA", "pB", "ppA"]);
  });

  it("a file already destroyed is never returned, and the walk does not go on through it", () => {
    const gone = { status: "destroyed" as const, destroyedAt: "2026-11-10T09:30:00.000Z" };
    const assets = [original("A"), derived("pA", "proxy", ["A"], gone), derived("tA", "ocr-text", ["A"], gone), derived("ttA", "translation", ["tA"]), derived("live", "ocr-text", ["A"])];
    expect(rule(assets, ["A"], true)).toEqual(["A", "live"]);
    expect(rule(assets, ["A"], false)).toEqual(["A"]);
  });

  it("an original is never taken as a derived file of another, and a file of nobody planned is left", () => {
    const assets = [original("A"), original("B"), derived("tB", "ocr-text", ["B"]), derived("orphan", "ocr-text", []), { ...derived("noderiv", "ocr-text", []), derivation: undefined } as Asset];
    expect(rule(assets, ["A"], true)).toEqual(["A"]);
  });
});

describe("goesWithDestroyed: a linked derived file is walked through, never taken (R864 4)", () => {
  it("a linked derived text is not returned; its live child in the library is, with include derived", () => {
    const assets = [original("A"), derived("L", "ocr-text", ["A"], linkedTo), derived("child", "translation", ["L"]), derived("childProxy", "proxy", ["L"])];
    expect(rule(assets, ["A"], true)).toEqual(["A", "child", "childProxy"]);
    // Without include derived the linked text is not walked (it is not a proxy), so nothing of it is taken, as for any derived text.
    expect(rule(assets, ["A"], false)).toEqual(["A"]);
  });

  it("a linked proxy is not returned; its proxy child is, also without include derived; its other child only with it", () => {
    const assets = [original("A"), derived("LP", "proxy", ["A"], linkedTo), derived("pp", "proxy", ["LP"]), derived("t", "ocr-text", ["LP"])];
    expect(rule(assets, ["A"], false)).toEqual(["A", "pp"]);
    expect(rule(assets, ["A"], true)).toEqual(["A", "pp", "t"]);
  });

  it("through two linked files in a row, the child first in the list", () => {
    const assets = [derived("deep", "translation", ["L2"]), derived("L2", "ocr-text", ["L1"], linkedTo), derived("L1", "transcript", ["A"], linkedTo), original("A")];
    expect(rule(assets, ["A"], true)).toEqual(["A", "deep"]);
  });

  it("a destroyed child of a linked file is not returned", () => {
    const assets = [original("A"), derived("L", "ocr-text", ["A"], linkedTo), derived("child", "translation", ["L"], { status: "destroyed", destroyedAt: "2026-11-10T09:30:00.000Z" })];
    expect(rule(assets, ["A"], true)).toEqual(["A"]);
  });
});
