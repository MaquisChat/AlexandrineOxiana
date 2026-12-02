/**
 * FR-795 (third fix round, R802): the page's record of its projects' kinds, filled only from the project lists the app
 * is answered, and emptied when the library closes or another library is opened.
 */
import { http, HttpResponse, type JsonBodyType } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { createClient } from "./client";
import { mayBeEncrypted, noteLibraryState, withProjectKinds } from "./projectKinds";
import { BASE, server, TOKEN, url, useMockService } from "../test/service";

useMockService();

const LIST = {
  projects: [
    { id: "p1", name: "Thesis", folder: "Thesis", encrypted: false, unlocked: true },
    { id: "p2", name: "Clinic", folder: "Clinic", encrypted: true, unlocked: true },
  ],
};

async function filled(list: JsonBodyType = LIST) {
  server.use(
    http.get(url("/projects"), () => HttpResponse.json(list)),
    http.post(url("/libraries/close"), () => HttpResponse.json({ closed: true })),
    http.post(url("/libraries/open"), () => HttpResponse.json({ libraryId: "lib-2", name: "Grant", mode: "read-write" })),
  );
  const client = withProjectKinds(createClient(BASE, TOKEN));
  noteLibraryState(client, { open: true, libraryId: "lib-1" });
  await client.request("GET", "/projects");
  return client;
}

describe("FR-795: the record of the projects' kinds", () => {
  it("knows nothing before a list was answered: any project may be encrypted", () => {
    const client = withProjectKinds(createClient(BASE, TOKEN));
    expect(mayBeEncrypted(client, "p1")).toBe(true);
    expect(mayBeEncrypted(client, undefined)).toBe(true);
  });

  it("is filled from the project list's answer: each project's own kind; one not listed may be encrypted", async () => {
    const client = await filled();
    expect(mayBeEncrypted(client, "p1")).toBe(false);
    expect(mayBeEncrypted(client, "p2")).toBe(true);
    expect(mayBeEncrypted(client, "p9")).toBe(true);
    expect(mayBeEncrypted(client, undefined)).toBe(true);
  });

  it("every project known plain: a project not named or not listed is taken as plain; one whose flag is not said is not", async () => {
    const plain = await filled({ projects: [LIST.projects[0]] });
    expect(mayBeEncrypted(plain, undefined)).toBe(false);
    expect(mayBeEncrypted(plain, "p9")).toBe(false);
    const unsaid = await filled({ projects: [LIST.projects[0], { id: "p3", name: "Old", folder: "Old" }] });
    expect(mayBeEncrypted(unsaid, "p3")).toBe(true);
    expect(mayBeEncrypted(unsaid, undefined)).toBe(true);
  });

  it.each([
    ["a library.state saying the library is closed", (c: ReturnType<typeof withProjectKinds>) => noteLibraryState(c, { open: false })],
    ["a library.state of another library", (c: ReturnType<typeof withProjectKinds>) => noteLibraryState(c, { open: true, libraryId: "lib-2" })],
    ["the app's own close", (c: ReturnType<typeof withProjectKinds>) => c.request("POST", "/libraries/close")],
    ["the app's own open of a library", (c: ReturnType<typeof withProjectKinds>) => c.request("POST", "/libraries/open", { body: { path: "/x" } })],
  ])("is emptied by %s", async (_name, change) => {
    const client = await filled();
    await change(client);
    expect(mayBeEncrypted(client, "p1")).toBe(true);
  });

  // Fourth fix round, Minor 1: the record belongs to ONE library.
  it("a list answered before any state, then another library's state: nothing of the first list is kept", async () => {
    server.use(http.get(url("/projects"), () => HttpResponse.json({ projects: [LIST.projects[0]] })));
    const client = withProjectKinds(createClient(BASE, TOKEN));
    await client.request("GET", "/projects");
    noteLibraryState(client, { open: true, libraryId: "lib-B" });
    expect(mayBeEncrypted(client, "x-of-B")).toBe(true);
    expect(mayBeEncrypted(client, undefined)).toBe(true);
  });

  it("a list sent before another library was opened and answered after it: dropped", async () => {
    let answer!: () => void;
    const answered = new Promise<void>((r) => (answer = r));
    onTestFinished(() => answer());
    server.use(
      http.get(url("/projects"), async () => {
        await answered;
        return HttpResponse.json({ projects: [LIST.projects[0]] });
      }),
      http.post(url("/libraries/open"), () => HttpResponse.json({ libraryId: "lib-B", name: "B", mode: "read-write" })),
    );
    const client = withProjectKinds(createClient(BASE, TOKEN));
    noteLibraryState(client, { open: true, libraryId: "lib-A" });
    const listOfA = client.request("GET", "/projects");
    await client.request("POST", "/libraries/open", { body: { path: "/b" } });
    noteLibraryState(client, { open: true, libraryId: "lib-B" });
    answer();
    await listOfA;
    expect(mayBeEncrypted(client, undefined)).toBe(true);
    expect(mayBeEncrypted(client, "p1")).toBe(true);
  });

  it("is kept through a state of the same library (the folder back, the library adopted again)", async () => {
    const client = await filled();
    noteLibraryState(client, { open: true, libraryId: "lib-1" });
    expect(mayBeEncrypted(client, "p1")).toBe(false);
  });

  it("a bad path still throws before anything is sent, as the client's own request does", async () => {
    const client = await filled();
    expect(() => client.request("GET", "projects")).toThrow();
  });
});
