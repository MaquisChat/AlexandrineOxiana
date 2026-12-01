import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { newId, pseudonymize, type Creator, type Participant } from "@ao/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PSEUDO_GOV, addSource, makeKit, makeProject, type Kit } from "../export/test-kit.js";
import { encryptBytes } from "./io.js";
import type { Tx } from "./mutate.js";
import { assignCodes, creatorKey, participantCodeOf, participantNames, participantWholeNames } from "./pseudonyms.js";
import { likelyParticipantPairs, projectDataKey, pseudonymCodeFor } from "./repo.js";
import type { ProjectJson } from "./state.js";

/** `assignCodes` on its own: a project holding the participants of `codes`, and a recording change. */
function codesFor(creators: Creator[], map: Map<string, string>, codes: string[]) {
  const projectId = newId();
  const participants: Participant[] = codes.map((code) => ({ id: newId(), projectId, code, consentIds: [] }));
  const data = { participants: [...participants] } as unknown as ProjectJson;
  const tx = { projectId, record: () => {} } as unknown as Tx;
  const r = assignCodes(creators, map, data, tx);
  return { ...r, participants, all: data.participants };
}
const by = (literal: string): Creator => ({ role: "interviewee", literal });

// Two records an older library may hold (it compared names by lower case only), whose names the
// strict key now makes equal: [the spelling coded P-001, the spelling coded P-002, a spelling equal
// to neither as written but to both by the strict key].
const PAIRS: Array<[string, string, string]> = [
  ["김 민수", "김민수", "김 민 수"],
  ["Ana  Peña", "Ana Peña", "ANA PEÑA"],
  ["ＡＮＡ", "ana", "Ana"],
];

describe("R427 (a): the more exact match wins in who-is-the-same-participant (I1 of the FR-A10 third review)", () => {
  it.each(PAIRS)("%j (P-001) and %j (P-002): a new source by each spelling goes to that record, in either map order; no participant is made", (a, b) => {
    for (const map of [new Map([[a, "P-001"], [b, "P-002"]]), new Map([[b, "P-002"], [a, "P-001"]])]) {
      const rb = codesFor([by(b)], new Map(map), ["P-001", "P-002"]);
      expect(rb.codes).toEqual(["P-002"]);
      expect(rb.participantIds).toEqual([rb.participants[1]!.id]);
      expect(rb.changed).toBe(false);
      expect(rb.all).toHaveLength(2);
      const ra = codesFor([by(a)], new Map(map), ["P-001", "P-002"]);
      expect(ra.codes).toEqual(["P-001"]);
      expect(ra.participantIds).toEqual([ra.participants[0]!.id]);
      expect(ra.changed).toBe(false);
    }
  });

  it.each(PAIRS)("%j / %j: a spelling equal to neither as written but to both by the strict key takes the map's first", (a, b, s) => {
    expect(codesFor([by(s)], new Map([[a, "P-001"], [b, "P-002"]]), ["P-001", "P-002"]).codes).toEqual(["P-001"]);
    expect(codesFor([by(s)], new Map([[b, "P-002"], [a, "P-001"]]), ["P-001", "P-002"]).codes).toEqual(["P-002"]);
  });
});

describe("R427 (a): a library holding both spellings, as the older code left it", () => {
  let kit: Kit;
  beforeEach(async () => {
    kit = await makeKit("ao-pseud-");
  });
  afterEach(async () => {
    await kit.close();
  });

  it.each(PAIRS)("%j (P-001) and %j (P-002): new sources and the profile capture's look-up each find their own record", async (a, b, s) => {
    const p = await makeProject(kit, PSEUDO_GOV, true);
    const add = (literal: string) => addSource(kit, p, { type: "book", title: "Fuente", creators: [by(literal)], issued: "2025", identifiable: true });
    // Two participants, P-001 and P-002, then the pseudonym map rewritten with both spellings, the
    // way the older code (lower case only) would have written it.
    await add(a);
    await add("Placeholder Person");
    const [p1, p2] = (await kit.repo.getFieldwork(p.id)).participants;
    expect([p1!.code, p2!.code]).toEqual(["P-001", "P-002"]);
    const k = projectDataKey(kit.repo, p.id)!;
    const body = JSON.stringify({ formatVersion: 1, map: { [a]: "P-001", [b]: "P-002" } });
    await writeFile(join(kit.lib.root, kit.repo.getProject(p.id).folder, "keys", "pseudonyms.json.enc"), await encryptBytes(k.key, k.keyId, body));

    // The profile capture's look-up gives what assignCodes gives.
    expect(await pseudonymCodeFor(kit.repo, p.id, [b])).toBe("P-002");
    expect(await pseudonymCodeFor(kit.repo, p.id, [a])).toBe("P-001");
    expect(await pseudonymCodeFor(kit.repo, p.id, [s])).toBe("P-001");
    const map = new Map([[a, "P-001"], [b, "P-002"]]);
    for (const n of [a, b, s]) expect(await pseudonymCodeFor(kit.repo, p.id, [n])).toBe(codesFor([by(n)], new Map(map), ["P-001", "P-002"]).codes[0]);

    const sb = await add(b);
    expect(sb.source.participantIds).toEqual([p2!.id]);
    const sa = await add(a);
    expect(sa.source.participantIds).toEqual([p1!.id]);
    expect((await kit.repo.getFieldwork(p.id)).participants).toHaveLength(2);
  });
});

describe("R427 (d): the guards of the strict identity key each have a test (M8 of the FR-A10 third review)", () => {
  it("a creator whose name holds an invisible character finds the existing participant (no new one)", () => {
    const r = codesFor([by("Ma​ria Cocina")], new Map([["Maria Cocina", "P-001"]]), ["P-001"]);
    expect(r.codes).toEqual(["P-001"]);
    expect(r.changed).toBe(false);
    expect(r.all).toHaveLength(1);
  });

  it("a key made only of invisible characters and spaces is compared as written", () => {
    const map = new Map([["​ ​", "P-001"]]);
    expect(codesFor([by("​ ​")], new Map(map), ["P-001"]).codes).toEqual(["P-001"]);
    // Another key that is nothing but invisible characters is another person, not P-001.
    const other = codesFor([by("⁠ ⁠")], new Map(map), ["P-001"]);
    expect(other.codes).toEqual(["P-002"]);
    expect(other.changed).toBe(true);
    expect(other.all).toHaveLength(2);
  });
});

describe("R438: a handle is one identity with or without its '@'; a name is never a handle", () => {
  const h = (handle: string): Creator => ({ role: "uploader", handle });

  it("the handles 'fake.dancer', '@fake.dancer' and '@@fake.dancer ' are ONE participant with one map entry", () => {
    const map = new Map<string, string>();
    const r = codesFor([h("fake.dancer"), h("@fake.dancer"), h("@@fake.dancer ")], map, []);
    expect(r.codes).toEqual(["P-001", "P-001", "P-001"]);
    expect(r.all).toHaveLength(1);
    expect([...map.keys()]).toEqual(["@fake.dancer"]);
    expect(creatorKey({ role: "uploader", literal: "Fake Dancer", handle: "fake.dancer" })).toBe("@fake.dancer");
  });

  it("guards: a literal is never a handle ('Ana' and '@ana' are two people; the literal 'fake.dancer' is not the handle)", () => {
    expect(creatorKey(by("fake.dancer"))).toBe("fake.dancer");
    const map = new Map<string, string>();
    const r = codesFor([h("@ana"), by("Ana"), h("ana")], map, []);
    expect(r.codes).toEqual(["P-001", "P-002", "P-001"]);
    expect(r.all).toHaveLength(2);
  });
});

describe("R440 (c): a full-width at-sign in front of a handle is read as '@'", () => {
  it("the handles '@x.dancer' and '\uFF20x.dancer' are ONE participant", () => {
    const h = (handle: string): Creator => ({ role: "uploader", handle });
    const r = codesFor([h("@x.dancer"), h("\uFF20x.dancer")], new Map(), []);
    expect(r.codes).toEqual(["P-001", "P-001"]);
    expect(r.all).toHaveLength(1);
  });
});

describe("R440 (d): a handle with nothing visible in it is no handle", () => {
  it("it falls through to the literal, else to the names, else to nothing", () => {
    expect(creatorKey({ handle: "\u200B", literal: "Ana", role: "uploader" })).toBe("Ana");
    expect(creatorKey({ handle: "\u200B", role: "uploader" })).toBeUndefined();
  });

  it("two creators whose only handles are invisible characters get no participant", () => {
    const r = codesFor([{ role: "uploader", handle: "\u200B" }, { role: "uploader", handle: "\u2060" }], new Map(), []);
    expect(r.codes).toEqual([undefined, undefined]);
    expect(r.all).toHaveLength(0);
  });
});

describe("FR-698: the folder-name list carries the exact choice to separate name details and a lone family name", () => {
  const ana = (details: Record<string, string>): Participant => ({ id: newId(), projectId: newId(), code: "P-001", details, consentIds: [] });

  it("(i) P-001 recorded by first and last name: 'Ana Peña' is P-001, 'Ana Pena' P-002; and the mirror image", () => {
    const list = participantNames(new Map([["Ana Pena", "P-002"]]), [ana({ firstName: "Ana", lastName: "Peña" })]);
    expect(pseudonymize("Entrevista a Ana Peña", list)).toBe("Entrevista a P-001");
    expect(pseudonymize("Entrevista a Ana Pena", list)).toBe("Entrevista a P-002");
    const mirror = participantNames(new Map([["Ana Peña", "P-002"]]), [ana({ firstName: "Ana", lastName: "Pena" })]);
    expect(pseudonymize("Entrevista a Ana Pena", mirror)).toBe("Entrevista a P-001");
    expect(pseudonymize("Entrevista a Ana Peña", mirror)).toBe("Entrevista a P-002");
  });

  it("R773 I2: a source by Ana Pena (P-002): 'Peña' and 'Pena' alone are her own code; and the mirror image", () => {
    const map = new Map([["Ana Peña", "P-001"], ["Ana Pena", "P-002"]]);
    const byPena = participantNames(map, [], [{ creator: { role: "interviewee", given: "Ana", family: "Pena" }, code: "P-002" }]);
    expect(pseudonymize("Peña y Pena hablan", byPena, ["P-002"])).toBe("P-002 y P-002 hablan");
    const byPenya = participantNames(map, [], [{ creator: { role: "interviewee", given: "Ana", family: "Peña" }, code: "P-001" }]);
    expect(pseudonymize("Peña y Pena hablan", byPenya, ["P-001"])).toBe("P-001 y P-001 hablan");
  });

  it("R783: a lone word spelled exactly as another participant's WHOLE name is that participant's code, even in the source's own participant's source (as before R773)", () => {
    const list = (map: ReadonlyMap<string, string>, creator: Creator) => participantNames(map, [], [{ creator, code: "P-002" }]);
    const maria: Creator = { role: "interviewee", given: "María", family: "Santos" };
    const santos = list(new Map([["Santos", "P-001"], ["María Santos", "P-002"]]), maria);
    expect(pseudonymize("La familia Santos", santos, ["P-002"])).toBe("La familia P-001");
    expect(pseudonymize("LA FAMILIA SANTOS", santos, ["P-002"])).toBe("LA FAMILIA P-001");
    expect(pseudonymize("La familia Santós", list(new Map([["Santós", "P-001"], ["María Santos", "P-002"]]), maria), ["P-002"])).toBe("La familia P-001");
    const pena = list(new Map([["Ana Pena", "P-002"], ["Peña", "P-001"]]), { role: "interviewee", given: "Ana", family: "Pena" });
    expect(pseudonymize("La familia Peña", pena, ["P-002"])).toBe("La familia P-001");
    const penya = list(new Map([["Pena", "P-001"], ["Ana Peña", "P-002"]]), { role: "interviewee", given: "Ana", family: "Peña" });
    expect(pseudonymize("La familia Pena", penya, ["P-002"])).toBe("La familia P-001");
    const rosaMaria = list(new Map([["Rosa", "P-001"], ["Rosa María Pérez", "P-002"]]), { role: "interviewee", given: "Rosa María", family: "Pérez" });
    expect(pseudonymize("Rosa habla", rosaMaria, ["P-002"])).toBe("P-001 habla");
    const rosa = list(new Map([["Rosa", "P-001"], ["Rosa Pérez", "P-002"]]), { role: "interviewee", given: "Rosa", family: "Pérez" });
    expect(pseudonymize("Rosa habla", rosa, ["P-002"])).toBe("P-001 habla");
    const cocinera = list(new Map([["Cocinera", "P-001"], ["@cocinera", "P-002"]]), { role: "uploader", literal: "@cocinera", handle: "@cocinera" });
    expect(pseudonymize("La Cocinera y la cocinera", cocinera, ["P-002"])).toBe("La P-001 y la P-001");
  });
});

describe("R773 I2: a folder name gives a lone name the code of the participant the source belongs to", () => {
  let kit: Kit;
  beforeEach(async () => {
    kit = await makeKit("ao-own-");
  });
  afterEach(async () => {
    await kit.close();
  });

  it("'La familia García' in a source by Luis Garcia is his code, not Ana García's", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true);
    const ana = await addSource(kit, p, { type: "interview", title: "Entrevista", identifiable: true, creators: [{ role: "interviewee", given: "Ana", family: "García" }] });
    expect(ana.source.folder).toContain("P-001 - Entrevista");
    const luis = await addSource(kit, p, { type: "interview", title: "La familia García", identifiable: true, creators: [{ role: "interviewee", given: "Luis", family: "Garcia" }] });
    expect(luis.source.folder).toContain("P-002 - La familia P-002");
    expect(luis.source.folder).not.toContain("García");
  });
});

describe("FR-699 (a): the Turkish I's are alike only where text is matched; who is the same person is unchanged", () => {
  it("'IŞIK' is replaced as Işık in text, but is not found as the participant 'ışık' by the identity look-up", () => {
    const map = new Map([["ışık", "P-001"], ["Isik", "P-002"]]);
    expect(pseudonymize("IŞIK anlatıyor", map)).toBe("P-001 anlatıyor");
    expect(participantCodeOf(map, "IŞIK")).toBeUndefined();
    expect(participantCodeOf(map, "ISIK")).toBe("P-002");
    expect(participantCodeOf(map, "ışık")).toBe("P-001");
  });
});

describe("FR-677: the likely pairs of a project's participants are said where the names are; nothing is merged", () => {
  let kit: Kit;
  beforeEach(async () => {
    kit = await makeKit("ao-pairs-");
  });
  afterEach(async () => {
    await kit.close();
  });

  it("a participant's whole names from its details: a full name, a handle, and first and last name joined; never a part alone", () => {
    const p: Participant = { id: newId(), projectId: newId(), code: "P-001", consentIds: [], details: { fullName: "Lucía Fernández", firstName: "Lucía", lastName: "Fernández", handle: "@lucia.f", phone: "600" } };
    expect(participantWholeNames([p])).toEqual([["Lucía Fernández", "P-001"], ["@lucia.f", "P-001"], ["Lucía Fernández", "P-001"]]);
  });

  it("two creators whose names differ only in accents, and a handle against a name: two participants, said as pairs; nothing is changed", async () => {
    const p = await makeProject(kit, PSEUDO_GOV, true);
    await addSource(kit, p, { type: "interview", title: "One", identifiable: true, creators: [{ role: "interviewee", given: "Lucía", family: "Fernández" }] });
    await addSource(kit, p, { type: "interview", title: "Two", identifiable: true, creators: [{ role: "interviewee", given: "Lucia", family: "Fernandez" }] });
    await addSource(kit, p, { type: "social-post", title: "Three", identifiable: true, creators: [{ role: "uploader", literal: "@maria.cocina", handle: "@maria.cocina" }] });
    await addSource(kit, p, { type: "interview", title: "Four", identifiable: true, creators: [{ role: "interviewee", given: "Maria", family: "Cocina" }] });
    await addSource(kit, p, { type: "interview", title: "Five", identifiable: true, creators: [{ role: "interviewee", given: "Maria", family: "Lopez" }] });
    const before = await kit.repo.getFieldwork(p.id);
    expect(before.participants.map((x) => x.code)).toEqual(["P-001", "P-002", "P-003", "P-004", "P-005"]);
    // R773 (I3): two codes per pair, and nothing else.
    expect(await likelyParticipantPairs(kit.repo, p.id, before.participants)).toEqual([
      ["P-001", "P-002"],
      ["P-003", "P-004"],
    ]);
    expect((await kit.repo.getFieldwork(p.id)).participants).toEqual(before.participants);
  });
});
