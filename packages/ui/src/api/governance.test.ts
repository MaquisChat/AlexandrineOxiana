import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, createClient } from "./client";
import { governanceApi, PictureCommentsConflict } from "./governance";

const baseUrl = "http://127.0.0.1:4317";
const token = "t".repeat(40);
const projectId = "project one";
const url = `${baseUrl}/projects/project%20one/governance`;
const yaml = "# règles 📷\r\nconsent:\r\n  instagramPictureComments: true\r\n";
const sha256 = createHash("sha256").update(yaml).digest("hex");
const baseSha256 = "a".repeat(64);
const readability = { violations: [], readable: true, issues: [], warnings: [] };
const file = { ...readability, yaml, sha256, timeZone: null };
const saved = { ...readability, loosened: [], sha256 };
const enable = { action: "enable", reason: "Dedicated test reason", by: "Test approver" } as const;
const carry = { action: "carry" } as const;
const conflict = { status: 409, code: "CONFLICT", message: "The rules could not be saved.", reason: undefined };

function setup(answer: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(answer));
  const api = governanceApi(createClient(baseUrl, token, { fetch }));
  return { api, fetch };
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps the legacy GET response and forwards the caller's signal", async () => {
  vi.stubGlobal("crypto", undefined);
  const { api, fetch } = setup(file);
  const signal = new AbortController().signal;
  await expect(api.getGovernance(projectId, { signal })).resolves.toEqual(file);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url, {
    method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal,
  });
});

it.each([false, true])("returns the strict boolean GET status %s", async (pictureCommentsApproved) => {
  const answer = { ...file, pictureCommentsApproved, libraryId: "lib-a" };
  const { api } = setup(answer);
  await expect(api.getGovernance(projectId)).resolves.toEqual(answer);
});

it("rejects a readable GET with approval off when the digest names another revision", async () => {
  const { api } = setup({ ...file, pictureCommentsApproved: false, sha256: baseSha256, libraryId: "lib-a" });
  await expect(api.getGovernance(projectId)).rejects.toMatchObject({ ...conflict, message: "The rules could not be loaded." });
});

it("keeps an unreadable file available for repair when the service returns placeholder text", async () => {
  const rules = { ...file, yaml: "", readable: false, pictureCommentsApproved: false, libraryId: "lib-a" };
  const { api } = setup(rules);
  await expect(api.getGovernance(projectId)).resolves.toEqual(rules);
});

it("ignores a malformed GET status even with raw true in the rules", async () => {
  const { api } = setup({ ...file, pictureCommentsApproved: "true" });
  await expect(api.getGovernance(projectId)).resolves.toEqual(file);
});

it.each([
  ["a stale version", { ...file, sha256: baseSha256 }],
  ["no version", { ...file, sha256: undefined }],
  ["missing rules", { ...file, yaml: undefined }],
] as const)("refuses a GET claiming approval with %s", async (_, rules) => {
  const { api } = setup({ ...rules, pictureCommentsApproved: true, libraryId: "lib-a" });
  await expect(api.getGovernance(projectId)).rejects.toMatchObject({ ...conflict, message: "The rules could not be loaded." });
});

it.each([
  ["unreadable rules", { ...file, readable: false }],
  ["a malformed readability status", { ...file, readable: "false" }],
] as const)("does not trust GET approval with %s", async (_, rules) => {
  const { api } = setup({ ...rules, pictureCommentsApproved: true, libraryId: "lib-a" });
  await expect(api.getGovernance(projectId)).resolves.toEqual({ ...rules, libraryId: "lib-a" });
});

it("refuses a GET claiming approval when hashing is unavailable", async () => {
  vi.stubGlobal("crypto", undefined);
  const { api } = setup({ ...file, pictureCommentsApproved: true, libraryId: "lib-a" });
  await expect(api.getGovernance(projectId)).rejects.toMatchObject({ ...conflict, message: "The rules could not be loaded." });
});

it.each([undefined, "", "Generic test reason"])("preserves the ordinary PUT shape with reason %s", async (reason) => {
  const { api, fetch } = setup(saved);
  vi.stubGlobal("crypto", undefined);
  await expect(api.putGovernance(projectId, yaml, baseSha256, reason)).resolves.toEqual(saved);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url, {
    method: "PUT", headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ yaml, baseSha256, ...(reason ? { reason } : {}) }),
  });
});

it("keeps false on an ordinary PUT and ignores a malformed approval status", async () => {
  const answer = { ...saved, pictureCommentsApproved: false, libraryId: "lib-a" };
  const { api } = setup(answer);
  await expect(api.putGovernance(projectId, yaml, baseSha256)).resolves.toEqual(answer);
  const { api: malformed } = setup({ ...saved, pictureCommentsApproved: 1 });
  await expect(malformed.putGovernance(projectId, yaml, baseSha256)).resolves.toEqual(saved);
});

it.each([
  ["unsolicited approval", { ...saved, pictureCommentsApproved: true, libraryId: "lib-a" }],
  ["a stale version", { ...saved, pictureCommentsApproved: false, sha256: baseSha256, libraryId: "lib-a" }],
  ["no version", { ...saved, pictureCommentsApproved: false, sha256: undefined, libraryId: "lib-a" }],
] as const)("rejects an ordinary PUT returning %s", async (_, answer) => {
  const { api } = setup(answer);
  const denied = api.putGovernance(projectId, yaml, baseSha256);
  await expect(denied).rejects.toMatchObject(conflict);
  await expect(denied).rejects.toBeInstanceOf(PictureCommentsConflict);
});

it.each([enable, carry])("sends only the fields for explicit $action and accepts the matching approval", async (pictureComments) => {
  const answer = { ...saved, pictureCommentsApproved: true, libraryId: "lib-a" };
  const { api, fetch } = setup(answer);
  const reason = pictureComments.action === "carry" ? "Generic test reason" : undefined;
  const action = { ...enable, ...pictureComments, stray: "Do not send this" };
  await expect(api.putGovernance(projectId, yaml, baseSha256, reason, action, undefined, "lib-a")).resolves.toEqual(answer);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url, {
    method: "PUT", headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ yaml, baseSha256, reason, libraryId: "lib-a", pictureComments }),
  });
});

describe.each([enable, carry])("explicit $action", (action) => {
  it.each([
    ["an older service response", saved],
    ["an off status", { ...saved, pictureCommentsApproved: false, libraryId: "lib-a" }],
    ["a truthy non-boolean approval", { ...saved, pictureCommentsApproved: "private text" }],
    ["a different rules version", { ...saved, pictureCommentsApproved: true, sha256: baseSha256, libraryId: "lib-a" }],
    ["no rules version", { ...saved, pictureCommentsApproved: true, sha256: undefined, libraryId: "lib-a" }],
    ["unreadable rules", { ...saved, pictureCommentsApproved: true, readable: false, libraryId: "lib-a" }],
    ["a truthy non-boolean readability status", { ...saved, pictureCommentsApproved: true, readable: "false", libraryId: "lib-a" }],
    ["a null response", null],
  ] as const)("rejects %s", async (_name, answer) => {
    const { api } = setup(answer);
    const denied = api.putGovernance(projectId, yaml, baseSha256, undefined, action, undefined, "lib-a");
    await expect(denied).rejects.toBeInstanceOf(ApiClientError);
    await expect(denied).rejects.toMatchObject(conflict);
  });
});

it.each([enable, carry])("fails an explicit $action before dispatch if exact-byte hashing is unavailable", async (action) => {
  vi.stubGlobal("crypto", undefined);
  const { api, fetch } = setup({ ...saved, pictureCommentsApproved: true, libraryId: "lib-a" });
  await expect(api.putGovernance(projectId, yaml, baseSha256, undefined, action, undefined, "lib-a")).rejects.toMatchObject(conflict);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([enable, carry])("does not dispatch $action cancelled while hashing the rules", async (action) => {
  const { api, fetch } = setup({ ...saved, pictureCommentsApproved: true, libraryId: "lib-a" });
  const controller = new AbortController();
  const pending = api.putGovernance(projectId, yaml, baseSha256, undefined, action, controller.signal, "lib-a");
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["", "Generic test reason"])("rejects enable before dispatch when the caller supplies a generic reason %j", async (reason) => {
  const { api, fetch } = setup({ ...saved, pictureCommentsApproved: true, libraryId: "lib-a" });
  await expect(api.putGovernance(projectId, yaml, baseSha256, reason, enable, undefined, "lib-a")).rejects.toMatchObject(conflict);
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects an unrecognized action before dispatch", async () => {
  const { api, fetch } = setup({ ...saved, pictureCommentsApproved: true, libraryId: "lib-a" });
  const invalid = { action: "unknown" } as unknown as typeof carry;
  await expect(api.putGovernance(projectId, yaml, baseSha256, undefined, invalid, undefined, "lib-a")).rejects.toMatchObject(conflict);
  expect(fetch).not.toHaveBeenCalled();
});

it("snapshots enable details before hashing the rules", async () => {
  const answer = { ...saved, pictureCommentsApproved: true, libraryId: "lib-a" };
  const { api, fetch } = setup(answer);
  const input = { ...enable };
  const pending = api.putGovernance(projectId, yaml, baseSha256, undefined, input, undefined, "lib-a");
  Object.assign(input, { action: "carry", reason: "Changed reason", by: "Changed approver" });
  await expect(pending).resolves.toEqual(answer);
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ yaml, baseSha256, libraryId: "lib-a", pictureComments: enable });
});

describe("the library a rules request names", () => {
  const putHeaders = { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" };

  it.each([
    ["lib-a", `${url}?libraryId=lib-a`],
    ["", url],
    [null, url],
    [undefined, url],
    [5, url],
  ] as const)("names the library %j on a read only when it is a non-empty text", async (libraryId, expected) => {
    const { api, fetch } = setup({ ...file, pictureCommentsApproved: false, libraryId: "lib-a" });
    await api.getGovernance(projectId, { libraryId: libraryId as string | null | undefined });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0]).toBe(expected);
  });

  it.each([
    ["lib-a", { yaml, baseSha256, libraryId: "lib-a" }],
    ["", { yaml, baseSha256 }],
    [undefined, { yaml, baseSha256 }],
    [null, { yaml, baseSha256 }],
    [5, { yaml, baseSha256 }],
  ] as const)("names the library %j on an ordinary save only when it is a non-empty text", async (libraryId, body) => {
    const { api, fetch } = setup({ ...saved, pictureCommentsApproved: false, libraryId: "lib-a" });
    // A caller outside the types (null, a number) is treated as naming none.
    await api.putGovernance(projectId, yaml, baseSha256, undefined, undefined, undefined, libraryId as string | undefined);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url, { method: "PUT", headers: putHeaders, body: JSON.stringify(body) });
  });

  describe.each([enable, carry])("an explicit $action", (action) => {
    it.each([undefined, "", null, 5])("is never sent without a library (%j)", async (libraryId) => {
      const { api, fetch } = setup({ ...saved, pictureCommentsApproved: true, libraryId: "lib-a" });
      const denied = api.putGovernance(projectId, yaml, baseSha256, undefined, action, undefined, libraryId as string | undefined);
      await expect(denied).rejects.toBeInstanceOf(PictureCommentsConflict);
      await expect(denied).rejects.toMatchObject(conflict);
      expect(fetch).not.toHaveBeenCalled();
    });

    it("sends the library with the decision", async () => {
      const { api, fetch } = setup({ ...saved, pictureCommentsApproved: true, libraryId: "lib-a" });
      await api.putGovernance(projectId, yaml, baseSha256, undefined, action, undefined, "lib-a");
      expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ yaml, baseSha256, libraryId: "lib-a", pictureComments: action });
    });
  });

  describe.each([true, false])("an answer reporting approval %s", (pictureCommentsApproved) => {
    it.each([["no library", {}], ["an empty library", { libraryId: "" }], ["a library that is not text", { libraryId: 5 }]] as const)(
      "is unverifiable with %s",
      async (_, library) => {
        const { api: reader } = setup({ ...file, pictureCommentsApproved, ...library });
        await expect(reader.getGovernance(projectId)).rejects.toMatchObject({ ...conflict, message: "The rules could not be loaded." });
        const { api: writer } = setup({ ...saved, pictureCommentsApproved, ...library });
        await expect(writer.putGovernance(projectId, yaml, baseSha256)).rejects.toMatchObject(conflict);
        await expect(writer.putGovernance(projectId, yaml, baseSha256, undefined, carry, undefined, "lib-a")).rejects.toMatchObject(conflict);
      },
    );
  });

  it.each([true, false, undefined])("treats an answer naming another library than the request as unverifiable (approval %s)", async (pictureCommentsApproved) => {
    const { api: reader } = setup({ ...file, pictureCommentsApproved, libraryId: "lib-b" });
    await expect(reader.getGovernance(projectId, { libraryId: "lib-a" })).rejects.toMatchObject({ ...conflict, message: "The rules could not be loaded." });
    const { api: writer } = setup({ ...saved, pictureCommentsApproved, libraryId: "lib-b" });
    await expect(writer.putGovernance(projectId, yaml, baseSha256, undefined, undefined, undefined, "lib-a")).rejects.toMatchObject(conflict);
    await expect(writer.putGovernance(projectId, yaml, baseSha256, undefined, carry, undefined, "lib-a")).rejects.toMatchObject(conflict);
  });

  it("accepts an older service's answer, which names no library, whether the request named one or not", async () => {
    const { api: reader } = setup(file);
    await expect(reader.getGovernance(projectId, { libraryId: "lib-a" })).resolves.toEqual(file);
    await expect(reader.getGovernance(projectId)).resolves.toEqual(file);
    const { api: writer } = setup(saved);
    await expect(writer.putGovernance(projectId, yaml, baseSha256, undefined, undefined, undefined, "lib-a")).resolves.toEqual(saved);
    await expect(writer.putGovernance(projectId, yaml, baseSha256)).resolves.toEqual(saved);
  });
});
