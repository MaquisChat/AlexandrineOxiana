import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AuditEvent } from "@ao/core";
import { backupsReading, backupsStatusText } from "@ao/shared";
import { auditedDestructions, parseObject, sha256 } from "./destruction-record.js";
import { backupProject } from "./export/backup.js";
import { addSource, makeKit, makeProject, scratchFile, type Kit } from "./export/test-kit.js";
import { certificateText } from "./repo/destroy.js";
import { appendLibraryEvent } from "./repo/repo.js";
import { destroyRaw, listDestructions } from "./retention.js";

/**
 * FR-770 (R704 1, 2): a destruction certificate and its amendment exactly as today's code writes them (made by
 * destroyRaw over an unencrypted project with one backup that held the file), kept as literal bytes, with the sha256
 * the audit log recorded for each. The reading a person is shown is made from these codes; the files and how they
 * verify do not change.
 */
const CERTIFICATE = [
  "{",
  "  \"formatVersion\": 1,",
  "  \"kind\": \"destruction-certificate\",",
  "  \"projectId\": \"01a22ffc-01ea-7e27-b20a-7a432b7d8b02\",",
  "  \"at\": \"2026-12-02T10:15:00.000Z\",",
  "  \"actor\": \"Dr. Ana Ruiz\",",
  "  \"rule\": {",
  "    \"rawDataDestroyAfter\": \"2026-12-01\"",
  "  },",
  "  \"method\": \"overwrite-then-unlink\",",
  "  \"includeDerived\": false,",
  "  \"assets\": [",
  "    {",
  "      \"assetId\": \"01a22ffc-0216-7ed9-b6b3-ae4f504f1240\",",
  "      \"sourceId\": \"01a22ffc-020d-75be-9958-e90d8867893c\",",
  "      \"role\": \"original\",",
  "      \"kind\": \"audio\",",
  "      \"path\": \"Projects/Py1vmw/Sources/2026-11-10 Smith - Interview one [f29w]/original/2026-11-10 Smith - Interview one.mp3\",",
  "      \"sha256\": \"ac0562bba4a57c6841cba10249e90ffc9895458763fae6885c9ee74fdce5ec90\",",
  "      \"bytes\": 3,",
  "      \"encrypted\": false",
  "    }",
  "  ],",
  "  \"trashedCopies\": [],",
  "  \"backups\": {",
  "    \"status\": \"pending\",",
  "    \"containing\": [",
  "      \"Backups/Py1vmw - backup - modified 2026-11-10 0930.zip\"",
  "    ],",
  "    \"deleted\": []",
  "  },",
  "  \"oldCopies\": {",
  "    \"status\": \"none\",",
  "    \"notDestroyed\": [],",
  "    \"note\": \"Old copies of the library left by a move: none known to this computer.\"",
  "  },",
  "  \"notice\": \"Each file was overwritten with zeros and then deleted. This is a best effort: on solid-state drives (SSD), on copy-on-write file systems (such as APFS, Btrfs or ZFS) and in file system snapshots, and wherever cloud sync or backup software outside this app copied the library, earlier copies of the data may still exist. This certificate covers the copies this app manages.\"",
  "}",
  "",
].join("\n");

const AMENDMENT = [
  "{",
  "  \"formatVersion\": 1,",
  "  \"kind\": \"destruction-certificate-amendment\",",
  "  \"projectId\": \"01a22ffc-01ea-7e27-b20a-7a432b7d8b02\",",
  "  \"certificate\": \"destruction-2026-12-02 1015.json\",",
  "  \"certificateSha256\": \"3b56c2d52ec9cda76fabaed26d6bea006e62a75f63be14b92b8e9c0ecb07d6c9\",",
  "  \"number\": 1,",
  "  \"at\": \"2026-12-02T10:15:00.000Z\",",
  "  \"backups\": {",
  "    \"removed\": [",
  "      {",
  "        \"file\": \"Backups/Py1vmw - backup - modified 2026-11-10 0930.zip\",",
  "        \"at\": \"2026-12-02T10:15:00.000Z\"",
  "      }",
  "    ],",
  "    \"noLongerPresent\": [],",
  "    \"notRemoved\": [],",
  "    \"freshBackup\": \"Backups/Py1vmw - backup - modified 2026-12-02 1015.zip\",",
  "    \"outstanding\": [],",
  "    \"status\": \"deleted\"",
  "  }",
  "}",
  "",
].join("\n");

/** The two audit events that record them (their `details` as written; the fold reads only these). */
const EVENTS = [
  { action: "delete", at: "2026-12-02T10:15:00.000Z", projectId: "01a22ffc-01ea-7e27-b20a-7a432b7d8b02", details: {"op": "retention.destroy", "certificate": "destruction-2026-12-02 1015.json", "certificateSha256": "3b56c2d52ec9cda76fabaed26d6bea006e62a75f63be14b92b8e9c0ecb07d6c9", "backupsToRemove": ["Backups/Py1vmw - backup - modified 2026-11-10 0930.zip"], "backupsUnreadable": [], "destroyedAssets": ["01a22ffc-0216-7ed9-b6b3-ae4f504f1240"], "txn": "01a22ffc-02a0-73cb-9c4f-774aecd71c0a", "changes": 2} },
  { action: "delete", at: "2026-12-02T10:15:00.000Z", projectId: "01a22ffc-01ea-7e27-b20a-7a432b7d8b02", details: {"op": "retention.backups", "certificate": "destruction-2026-12-02 1015.json", "certificateSha256": "3b56c2d52ec9cda76fabaed26d6bea006e62a75f63be14b92b8e9c0ecb07d6c9", "amendment": "destruction-2026-12-02 1015.amendment-1.json", "amendmentSha256": "0222b4ab396bf4ad71c6d0b314edd178f257071281c4c45519fca75a8d863b4d", "stepAt": "2026-12-02T10:15:00.000Z", "status": "deleted", "removed": ["Backups/Py1vmw - backup - modified 2026-11-10 0930.zip"], "noLongerPresent": [], "notRemoved": [], "freshBackup": "Backups/Py1vmw - backup - modified 2026-12-02 1015.zip", "txn": "01a22ffc-0342-7858-8296-2e7229311ef2", "changes": 0} },
] as unknown as AuditEvent[];

const CERTIFICATE_SHA256 = "3b56c2d52ec9cda76fabaed26d6bea006e62a75f63be14b92b8e9c0ecb07d6c9";
const AMENDMENT_SHA256 = "0222b4ab396bf4ad71c6d0b314edd178f257071281c4c45519fca75a8d863b4d";

describe("a destruction certificate made by today's code, read for a person (FR-770)", () => {
  it("verifies as before: its bytes and its amendment's are the ones the audit log records, and writing what is read gives the same bytes", () => {
    const [a] = auditedDestructions(EVENTS).list;
    expect(a?.certificate).toBe("destruction-2026-12-02 1015.json");
    expect(a?.certificateSha256).toBe(CERTIFICATE_SHA256);
    expect(sha256(Buffer.from(CERTIFICATE, "utf8"))).toBe(a!.certificateSha256);
    expect(a?.amendments.map((x) => [x.name, x.sha256])).toEqual([["destruction-2026-12-02 1015.amendment-1.json", AMENDMENT_SHA256]]);
    expect(sha256(Buffer.from(AMENDMENT, "utf8"))).toBe(AMENDMENT_SHA256);
    expect(certificateText(parseObject(Buffer.from(CERTIFICATE))!)).toBe(CERTIFICATE);
    expect(certificateText(parseObject(Buffer.from(AMENDMENT))!)).toBe(AMENDMENT);
  });

  it("is read in sentences with their dates, the codes kept in the file; the bytes still verify after the reading", () => {
    const original = parseObject(Buffer.from(CERTIFICATE))!;
    const content = parseObject(Buffer.from(AMENDMENT))!;
    expect(backupsReading(original, [{ verified: true, content }])).toEqual([
      { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("pending") },
      { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("deleted") },
    ]);
    // The codes are what is verified: they stay in the file as written.
    expect((original.backups as { status: string }).status).toBe("pending");
    expect((content.backups as { status: string }).status).toBe("deleted");
    expect(certificateText(original)).toBe(CERTIFICATE);
    expect(sha256(certificateText(original))).toBe(CERTIFICATE_SHA256);
    expect(sha256(certificateText(content))).toBe(AMENDMENT_SHA256);
  });
});

/**
 * R706 Minor 2: the same literal bytes, and the same audit events, in a library on disk, read through the real path
 * (listDestructions: readPlain, onDisk, the audit log's fold); and what destroyRaw writes today has the fixture's
 * fields, so a change of the certificate's shape fails here.
 */
describe("the fixture through the real read path, and against what destroyRaw writes today (R706 Minor 2)", () => {
  let kit: Kit | undefined;
  afterEach(async () => {
    await kit?.close();
    kit = undefined;
  });

  const GOV = `identifiability:
  containsIdentifiable: true
  pseudonymizeFileNames: false
  deidentifiedExportsOnly: true
encryption:
  atRest: optional
consent:
  requireLegalBasis: false
retention:
  rawDataDestroyAfter: 2026-12-01
captureMethods: [manual_upload]
`;

  it("written into a library with its audit events, listDestructions finds the certificate and its amendment verified", async () => {
    kit = await makeKit("ao-reading-");
    const p = await makeProject(kit, GOV);
    const folder = kit.repo.getProject(p.id).folder;
    const dir = join(kit.lib.root, ...folder.split("/"), "retention");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "destruction-2026-12-02 1015.json"), CERTIFICATE);
    await writeFile(join(dir, "destruction-2026-12-02 1015.amendment-1.json"), AMENDMENT);
    for (const e of EVENTS) await appendLibraryEvent(kit.repo, p.id, e.action, e.details as Record<string, unknown>);
    const [rec, ...rest] = await listDestructions(kit.repo, p.id);
    expect(rest).toEqual([]);
    expect(rec).toMatchObject({ certificateFile: `${folder}/retention/destruction-2026-12-02 1015.json`, certificateSha256: CERTIFICATE_SHA256, verified: true });
    expect(rec!.problem).toBeUndefined();
    expect(rec!.amendments.map((a) => [a.file, a.sha256, a.verified])).toEqual([[`${folder}/retention/destruction-2026-12-02 1015.amendment-1.json`, AMENDMENT_SHA256, true]]);
    expect(rec!.original).toEqual(JSON.parse(CERTIFICATE));
    expect(backupsReading(rec!.original, rec!.amendments)).toEqual([
      { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("pending") },
      { at: "2026-12-02T10:15:00.000Z", text: backupsStatusText("deleted") },
    ]);
  });

  /** Every field name, at every depth, with the type of its value (an array by its first element's). */
  const shape = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.length ? [shape(v[0])] : [];
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)]));
    return v === null ? "null" : typeof v;
  };

  it("what destroyRaw writes today (one backup holding the file) has exactly the fixture's fields", async () => {
    kit = await makeKit("ao-reading-");
    const p = await makeProject(kit, GOV);
    const f = await scratchFile(kit, "interview.mp3", "RAW");
    const sf = await addSource(kit, p, { type: "interview", title: "Interview one", identifiable: true, files: [{ path: f, role: "original", handling: "copy" }] });
    await backupProject(kit.repo, p.id);
    kit.clock.now = new Date("2026-12-02T10:15:00.000Z");
    const r = await destroyRaw(kit.repo, p.id, [sf.assets[0]!.id], "Dr. Ana Ruiz");
    expect(r.amendments).toHaveLength(1);
    const written = JSON.parse(await readFile(r.certificatePath, "utf8"));
    const amendment = JSON.parse(await readFile(join(kit.lib.root, ...r.amendments[0]!.file.split("/")), "utf8"));
    expect(shape(written)).toEqual(shape(JSON.parse(CERTIFICATE)));
    expect(shape(amendment)).toEqual(shape(JSON.parse(AMENDMENT)));
    expect(Object.keys(written)).toEqual(Object.keys(JSON.parse(CERTIFICATE)));
    expect(Object.keys(amendment)).toEqual(Object.keys(JSON.parse(AMENDMENT)));
  });
});
