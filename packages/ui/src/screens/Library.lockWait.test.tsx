/**
 * FR-828 point 4 (round 29, stage 3): the service answers "Lock project" only once the project's work has stopped, up to
 * 2 seconds later. The screen counts the project as locked at the press, not at the answer: what was read from it goes
 * at once and the unlock form is shown, and an unlock made while the answer is still out is not undone when it arrives.
 * The stand-in service HOLDS the lock's answer until the test lets it go. After a lock that fails, the screen reads the
 * project list again and shows what the service holds.
 *
 * FR-884: a project list asked for before a lock (as the new-project dialog closes) and answered after it still calls
 * the project unlocked; the screen takes the list, but not that.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { CURRENT_RW, libraryHandlers, PROJECTS, server, serviceError, sseAttempts, testApi, url, useMockService } from "../test/service";
import { Library } from "./Library";

useMockService();

const PASSPHRASE_FIELD = "Passphrase or recovery code";

/**
 * The service: "Clinic interviews" (p2) is unlocked by an unlock and locked by a lock, as the service does at once; the
 * lock's answer is held until `release()`. `failure(n)` makes the n-th lock fail with that answer instead (the service
 * still locks when `lockedOnFailure`). After a failed lock, the project list's reads fail (`listFails`), or are answered
 * as the service holds the project when they arrive but held until `releaseList()` (`holdList`).
 */
function serve(o: { failure?: (n: number) => Response | undefined; lockedOnFailure?: boolean; listFails?: boolean; holdList?: boolean } = {}) {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  let releaseList = () => {};
  const listHeld = new Promise<void>((r) => (releaseList = r));
  onTestFinished(() => {
    release();
    releaseList();
  });
  /** `sources`: how many times the list of "Clinic interviews"'s sources was asked for. */
  const seen = { locks: 0, unlocks: 0, reads: 0, failed: false, listsAfterFailure: 0, unlocked: false, sources: 0 };
  server.use(
    http.get(url("/projects/p2/sources"), () => {
      seen.sources++;
      return undefined;
    }),
    http.get(url("/jobs"), () => {
      seen.reads++;
      return HttpResponse.json({ workerReady: true, imports: [], proxyFailures: [], ocrFailures: [], transcriptions: [] });
    }),
    http.get(url("/projects"), async () => {
      const body = { projects: PROJECTS.projects.map((p) => (p.id === "p2" ? { ...p, unlocked: seen.unlocked } : p)) };
      if (!seen.failed) return HttpResponse.json(body);
      seen.listsAfterFailure++;
      if (o.listFails) return serviceError(500, "INTERNAL", "");
      if (o.holdList) await listHeld;
      return HttpResponse.json(body);
    }),
    http.post(url("/projects/:id/unlock"), () => {
      seen.unlocks++;
      seen.unlocked = true;
      return HttpResponse.json({ unlocked: true });
    }),
    http.post(url("/projects/:id/lock"), async () => {
      const n = ++seen.locks;
      const failure = o.failure?.(n);
      if (!failure || o.lockedOnFailure) seen.unlocked = false;
      await held;
      if (failure) seen.failed = true;
      return failure ?? HttpResponse.json({ unlocked: false });
    }),
    ...libraryHandlers(),
  );
  return { seen, release: () => release(), releaseList: () => releaseList() };
}

/** Unlocks "Clinic interviews" through the screen; resolves once its sources are shown. */
async function unlockClinic(user: ReturnType<typeof userEvent.setup>, first = true) {
  if (first) await user.click(await screen.findByRole("button", { name: /Clinic interviews/ }));
  await user.type(await screen.findByLabelText(PASSPHRASE_FIELD), "pw");
  await user.click(screen.getByRole("button", { name: "Unlock" }));
  expect(await screen.findByText("Ethnography at Work")).toBeTruthy();
}

const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 20));
  });

describe("FR-828 point 4: Lock project while the service's answer is still out", () => {
  it("at the press, before the answer: the decrypted list is gone, the unlock form is shown, Lock project is not", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks).toBe(1));
    // The answer is still held.
    expect(screen.queryByLabelText(PASSPHRASE_FIELD), "the unlock form is shown before the answer").not.toBeNull();
    expect(screen.queryByText("Ethnography at Work"), "the decrypted list is gone before the answer").toBeNull();
    expect(screen.queryByRole("table", { name: "Sources" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    svc.release();
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD)).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("an unlock made while the lock's answer is held succeeds, and the answer arriving afterwards does not show the project locked", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks).toBe(1));
    expect(screen.queryByLabelText(PASSPHRASE_FIELD), "the unlock form is shown before the answer").not.toBeNull();
    await unlockClinic(user, false);
    expect(svc.seen.unlocks).toBe(2);
    const reads = svc.seen.reads;
    // The lock's answer arrives: the screen reads the running transcriptions after it (so the answer has been handled).
    svc.release();
    await waitFor(() => expect(svc.seen.reads).toBe(reads + 1));
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD), "the project is shown unlocked after the late answer").toBeNull();
    expect(screen.getByText("Ethnography at Work")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lock project" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the running transcriptions are read once, after the answer", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await flush();
    const reads = svc.seen.reads;
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks).toBe(1));
    await flush();
    expect(svc.seen.reads, "nothing is read before the answer").toBe(reads);
    svc.release();
    await waitFor(() => expect(svc.seen.reads).toBe(reads + 1));
    await flush();
    expect(svc.seen.reads).toBe(reads + 1);
  });

  it("a press after an unlock made while the first answer is held always locks: a second request at once, shown locked at once and after both answers; one more unlock shows it unlocked", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks).toBe(1));
    // Unlocked again while the first answer is held, and "Lock project" pressed again.
    await unlockClinic(user, false);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks, "a second lock request is sent before anything is answered").toBe(2));
    expect(screen.queryByLabelText(PASSPHRASE_FIELD), "the unlock form is shown at the second press").not.toBeNull();
    expect(screen.queryByText("Ethnography at Work")).toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    // Both answers arrive: the project is still shown locked.
    const reads = svc.seen.reads;
    svc.release();
    await waitFor(() => expect(svc.seen.reads).toBe(reads + 2));
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD), "still shown locked after both answers").not.toBeNull();
    expect(screen.queryByText("Ethnography at Work")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // One more unlock: shown unlocked, and it stays so.
    await unlockClinic(user, false);
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD)).toBeNull();
    expect(screen.getByText("Ethnography at Work")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lock project" })).toBeTruthy();
    expect(svc.seen.locks).toBe(2);
  });

  it("(5a) a lock that fails while the service still holds the key: the failure line, and the project open again without the passphrase; a press then locks again", async () => {
    const svc = serve({ failure: (n) => (n === 1 ? serviceError(500, "INTERNAL", "") : undefined) });
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    svc.release();
    expect((await screen.findByRole("alert")).textContent).toBe("Locking the project could not be done.");
    await waitFor(() => expect(screen.queryByText("Ethnography at Work"), "the project's sources are shown again").not.toBeNull());
    expect(screen.queryByLabelText(PASSPHRASE_FIELD)).toBeNull();
    expect(screen.getByRole("button", { name: "Lock project" })).toBeTruthy();
    expect(svc.seen.unlocks).toBe(1);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks).toBe(2));
    expect(screen.queryByLabelText(PASSPHRASE_FIELD)).not.toBeNull();
  });

  it("(5b) a lock request that fails although the service locked (the answer lost): the screen stays on locked, with the failure line", async () => {
    const svc = serve({ failure: () => serviceError(500, "INTERNAL", ""), lockedOnFailure: true });
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    svc.release();
    expect((await screen.findByRole("alert")).textContent).toBe("Locking the project could not be done.");
    await waitFor(() => expect(svc.seen.listsAfterFailure).toBe(1));
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD)).not.toBeNull();
    expect(screen.queryByText("Ethnography at Work")).toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("Locking the project could not be done.");
  });

  it("(5c) a lock request that fails and a list read that fails too: the screen stays on locked, with the failure line", async () => {
    const svc = serve({ failure: () => serviceError(500, "INTERNAL", ""), listFails: true });
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    svc.release();
    expect((await screen.findByRole("alert")).textContent).toBe("Locking the project could not be done.");
    await waitFor(() => expect(svc.seen.listsAfterFailure).toBe(1));
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD)).not.toBeNull();
    expect(screen.queryByText("Ethnography at Work")).toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["Locking the project could not be done."]);
  });

  it("(5d) the list read after a failed lock is dropped when the project was locked again meanwhile (unlocked, then Lock project pressed again)", async () => {
    const svc = serve({ failure: (n) => (n === 1 ? serviceError(500, "INTERNAL", "") : undefined), holdList: true });
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    svc.release();
    expect((await screen.findByRole("alert")).textContent).toBe("Locking the project could not be done.");
    // The list read is out (answered "unlocked" by the service, held on its way); the person unlocks and locks again.
    await waitFor(() => expect(svc.seen.listsAfterFailure).toBe(1));
    await unlockClinic(user, false);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks).toBe(2));
    await flush();
    svc.releaseList();
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD), "the late list read does not undo the second lock").not.toBeNull();
    expect(screen.queryByText("Ethnography at Work")).toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
  });

  it("a running-transcriptions read sent when the screen opens and answered during the lock's wait, listing the locked project's run, shows no line, also when the lock's own read fails", async () => {
    let releaseLock = () => {};
    const lockHeld = new Promise<void>((r) => (releaseLock = r));
    let releaseFirst = () => {};
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    onTestFinished(() => {
      releaseLock();
      releaseFirst();
    });
    let reads = 0;
    server.use(
      http.get(url("/jobs"), async () => {
        reads++;
        if (reads === 1) {
          await firstHeld;
          return HttpResponse.json({ workerReady: true, imports: [], proxyFailures: [], ocrFailures: [], transcriptions: [{ jobId: "j1", projectId: "p2", status: "running", progress: 0.05 }] });
        }
        return serviceError(500, "INTERNAL", "The service failed.");
      }),
      http.post(url("/projects/:id/unlock"), () => HttpResponse.json({ unlocked: true })),
      http.post(url("/projects/:id/lock"), async () => {
        await lockHeld;
        return HttpResponse.json({ unlocked: false });
      }),
      ...libraryHandlers(),
    );
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    releaseFirst();
    await flush();
    expect(screen.queryByText(/Transcribing recordings/), "no line from the earlier read during the wait").toBeNull();
    releaseLock();
    await waitFor(() => expect(reads).toBe(2));
    await flush();
    expect(screen.queryByText(/Transcribing recordings/), "no line from the earlier read after the answer").toBeNull();
  });
});

type ListedProject = (typeof PROJECTS.projects)[number];

/** The projects as the service holds them now: "Clinic interviews" unlocked or not (`serve`). */
const projectsNow = (svc: ReturnType<typeof serve>): ListedProject[] => PROJECTS.projects.map((p) => (p.id === "p2" ? { ...p, unlocked: svc.seen.unlocked } : p));

const listed = (name: RegExp) => within(screen.getByRole("navigation", { name: "Projects" })).queryByRole("button", { name });

/** A project made in another window: only a held list tells of it. */
const HARBOUR: ListedProject = { id: "p3", name: "Harbour survey", folder: "Harbour survey", encrypted: false, unlocked: true, profiles: [] };

/** The next read of the project list takes the projects as they are when it arrives, and HARBOUR, and is held until `arrive()`. */
function holdNextList(projects: () => ListedProject[]) {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  onTestFinished(() => release());
  const list = {
    asked: 0,
    /** Lets the answer go and waits until the screen has taken it: HARBOUR is listed. */
    async arrive() {
      expect(listed(/Harbour survey/)).toBeNull();
      release();
      await waitFor(() => expect(listed(/Harbour survey/), "the project made in another window is listed").not.toBeNull());
      await flush();
    },
  };
  server.use(
    http.get(
      url("/projects"),
      async () => {
        list.asked++;
        const now = [...projects(), HARBOUR];
        await held;
        return HttpResponse.json({ projects: now });
      },
      { once: true },
    ),
  );
  return list;
}

/** "New project" opened and cancelled, so that the screen reads the project list again; that read's answer is held. */
async function listOut(user: ReturnType<typeof userEvent.setup>, projects: () => ListedProject[]) {
  const list = holdNextList(projects);
  await user.click(screen.getByRole("button", { name: "New project" }));
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(list.asked).toBe(1));
  return list;
}

const field = () => screen.queryByLabelText(PASSPHRASE_FIELD) as HTMLInputElement | null;

describe("FR-884: a project list asked for before a lock and answered after it", () => {
  it("(1) Lock project is pressed while the list is out: the unlock form and the letters typed into it stay, Lock project does not come back, and nothing of the project is asked for", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    const list = await listOut(user, () => projectsNow(svc));
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await user.type(await screen.findByLabelText(PASSPHRASE_FIELD), "half a pass");
    const asked = svc.seen.sources;
    await list.arrive();
    expect(field()?.value, "the unlock form, as the person left it").toBe("half a pass");
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    expect(svc.seen.sources, "the locked project's sources are not asked for").toBe(asked);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  for (const open of [true, false]) {
    it(`(2) locked and unlocked again before the list arrives, which holds the project from while it was ${open ? "open" : "locked"}: the project stays open`, async () => {
      const svc = serve();
      const user = userEvent.setup();
      render(<Library api={testApi()} current={CURRENT_RW as never} />);
      await user.click(await screen.findByRole("button", { name: /Clinic interviews/ }));
      await screen.findByLabelText(PASSPHRASE_FIELD);
      if (open) await unlockClinic(user, false);
      const list = await listOut(user, () => projectsNow(svc));
      if (!open) await unlockClinic(user, false);
      await user.click(screen.getByRole("button", { name: "Lock project" }));
      await waitFor(() => expect(svc.seen.locks).toBe(1));
      await unlockClinic(user, false);
      await list.arrive();
      expect(field()).toBeNull();
      expect(screen.getByText("Ethnography at Work")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Lock project" })).toBeTruthy();
      expect(listed(/Clinic interviews/)?.textContent).not.toMatch(/Locked/);
    });
  }

  it("(3) the lock is learned from a refusal while the list is out: the unlock form and the letters typed into it stay", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    const list = await listOut(user, () => projectsNow(svc));
    // Locked elsewhere (another window): the next read of its sources is refused.
    let refused = 0;
    server.use(
      http.get(url("/projects/p2/sources"), () => {
        refused++;
        return serviceError(423, "PROJECT_LOCKED", "This project is locked.");
      }),
    );
    await user.type(screen.getByLabelText("Search sources"), "x");
    await user.type(await screen.findByLabelText(PASSPHRASE_FIELD), "half a pass");
    const asked = refused;
    expect(asked).toBeGreaterThan(0);
    await list.arrive();
    expect(field()?.value, "the unlock form, as the person left it").toBe("half a pass");
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    expect(refused, "the locked project's sources are not asked for").toBe(asked);
  });

  it("(3) the lock is learned from the frame that says the projects were locked while the library's folder was gone: the unlock form stays", async () => {
    const svc = serve();
    const enc = new TextEncoder();
    let events!: ReadableStreamDefaultController<Uint8Array>;
    const send = (type: string, data: unknown) => events.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
    server.use(
      http.get(url("/events"), () => {
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            events = c;
            send("library.state", { open: true, ...CURRENT_RW, integrityWarnings: [], projectWarnings: {} });
          },
        });
        return new HttpResponse(stream, { headers: { "content-type": "text/event-stream" } });
      }),
    );
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    const list = await listOut(user, () => projectsNow(svc));
    send("source.wait", { libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true } });
    await user.type(await screen.findByLabelText(PASSPHRASE_FIELD), "half a pass");
    const asked = svc.seen.sources;
    await list.arrive();
    expect(field()?.value, "the unlock form, as the person left it").toBe("half a pass");
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    expect(svc.seen.sources, "the locked project's sources are not asked for").toBe(asked);
  });

  it("(4) the list is not dropped for the lock: a project made meanwhile is listed, and another project's lock that it tells of is shown", async () => {
    const svc = serve();
    const tide = { id: "p4", name: "Tide-line interviews", folder: "Tide-line interviews", encrypted: true, unlocked: true, profiles: ["gdpr"] };
    // Two encrypted projects are open when the screen opens; one of them is then locked in another window.
    svc.seen.unlocked = true;
    server.use(http.get(url("/projects"), () => HttpResponse.json({ projects: [...projectsNow(svc), tide] }), { once: true }));
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await user.click(await screen.findByRole("button", { name: /Clinic interviews/ }));
    expect(await screen.findByText("Ethnography at Work")).toBeTruthy();
    expect(listed(/Tide-line interviews/)?.textContent).not.toMatch(/Locked/);
    const list = await listOut(user, () => [...projectsNow(svc), { ...tide, unlocked: false }]);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await screen.findByLabelText(PASSPHRASE_FIELD);
    await list.arrive();
    expect(listed(/Tide-line interviews/)?.textContent, "locked in the other window").toMatch(/Locked/);
    expect(field(), "the project locked here stays locked").not.toBeNull();
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
  });

  for (const has of [true, false]) {
    it(`(4) an encrypted project just made and locked at once, before the list read as the dialog closed (${has ? "which holds it, unlocked" : "which does not hold it yet"}) arrives: it stays listed, and locked`, async () => {
      const svc = serve();
      const made = { id: "p4", name: "Clinic follow-up", folder: "Clinic follow-up", encrypted: true, unlocked: true, profiles: ["hipaa"] };
      server.use(http.post(url("/projects"), () => HttpResponse.json({ project: made, recoveryCode: "R7QX-2M9P-KD4T-8HWN-C3VB-Y6FJ" })));
      const user = userEvent.setup();
      render(<Library api={testApi()} current={CURRENT_RW as never} />);
      await screen.findByRole("button", { name: /Clinic interviews/ });
      await user.click(screen.getByRole("button", { name: "New project" }));
      const dialog = await screen.findByRole("dialog");
      await user.type(within(dialog).getByRole("textbox", { name: "Project name" }), made.name);
      await user.type(within(dialog).getByLabelText("Passphrase"), "correct horse battery");
      await user.type(within(dialog).getByLabelText("Passphrase again"), "correct horse battery");
      await user.click(within(dialog).getByRole("button", { name: "Create project" }));
      const step = await screen.findByRole("dialog", { name: "Save the recovery code" });
      const list = holdNextList(() => [...projectsNow(svc), ...(has ? [made] : [])]);
      await user.click(within(step).getByRole("checkbox", { name: "I have saved the recovery code" }));
      await user.click(within(step).getByRole("button", { name: "Done" }));
      await waitFor(() => expect(list.asked).toBe(1));
      await user.click(await screen.findByRole("button", { name: "Lock project" }));
      await user.type(await screen.findByLabelText(PASSPHRASE_FIELD), "half a pass");
      await list.arrive();
      expect(listed(/Clinic follow-up/)?.textContent).toMatch(/Locked/);
      expect(field()?.value, "the unlock form, as the person left it").toBe("half a pass");
      expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    });
  }

  it("(5) a list asked for after a lock is believed: the project unlocked in another window since is shown open", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await screen.findByLabelText(PASSPHRASE_FIELD);
    svc.release();
    await flush();
    svc.seen.unlocked = true;
    const list = await listOut(user, () => projectsNow(svc));
    await list.arrive();
    expect(field()).toBeNull();
    expect(screen.getByRole("button", { name: "Lock project" })).toBeTruthy();
    expect(listed(/Clinic interviews/)?.textContent).not.toMatch(/Locked/);
  });

  it("(6) a refusal shows a project to be locked that the lists call not encrypted: the older list does not take the unlock form away", async () => {
    const svc = serve();
    const notEncrypted = () => projectsNow(svc).map((p) => (p.id === "p2" ? { ...p, encrypted: false, unlocked: true } : p));
    server.use(http.get(url("/projects"), () => HttpResponse.json({ projects: notEncrypted() }), { once: true }));
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await user.click(await screen.findByRole("button", { name: /Clinic interviews/ }));
    expect(await screen.findByText("Ethnography at Work")).toBeTruthy();
    const list = await listOut(user, notEncrypted);
    server.use(http.get(url("/projects/p2/sources"), () => serviceError(423, "PROJECT_LOCKED", "This project is locked.")));
    await user.type(screen.getByLabelText("Search sources"), "x");
    await user.type(await screen.findByLabelText(PASSPHRASE_FIELD), "half a pass");
    await list.arrive();
    expect(field()?.value, "the unlock form, as the person left it").toBe("half a pass");
  });
});

describe("FR-1149: what was learned of the locks while a project list was out", () => {
  /** The event stream, open at once; `locked()` sends the frame that says every project was locked while the folder was gone. */
  function stream() {
    const enc = new TextEncoder();
    let events: ReadableStreamDefaultController<Uint8Array> | undefined;
    const send = (type: string, data: unknown) => events!.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
    server.use(
      http.get(url("/events"), () => {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            events = c;
            send("library.state", { open: true, ...CURRENT_RW, integrityWarnings: [], projectWarnings: {} });
          },
        });
        return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
      }),
    );
    return {
      opened: () => waitFor(() => expect(events).toBeDefined()),
      async locked() {
        send("source.wait", { libraryFolder: { lockWaiting: false, gone: true, projectsLocked: true } });
        await flush();
      },
    };
  }
  const tide: ListedProject = { id: "p4", name: "Tide-line interviews", folder: "Tide-line interviews", encrypted: true, unlocked: true, profiles: ["gdpr"] };

  it("a list asked for while the project was locked and answered after its unlock does not put “Locked” back", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await user.click(await screen.findByRole("button", { name: /Clinic interviews/ }));
    await screen.findByLabelText(PASSPHRASE_FIELD);
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    const list = await listOut(user, () => projectsNow(svc));
    await unlockClinic(user, false);
    expect(listed(/Clinic interviews/)?.textContent).not.toMatch(/Locked/);
    await list.arrive();
    expect(listed(/Clinic interviews/)?.textContent).not.toMatch(/Locked/);
    expect(screen.getByText("Ethnography at Work")).toBeTruthy();
    expect(field()).toBeNull();
  });

  it("the first list, asked for before the frame that says the projects were locked and answered after it: the project is shown locked, with the unlock form, and its sources are not asked for", async () => {
    const svc = serve();
    svc.seen.unlocked = true;
    const events = stream();
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    let asked = 0;
    server.use(
      http.get(url("/projects"), async () => {
        const now = projectsNow(svc);
        if (++asked === 1) await held;
        return HttpResponse.json({ projects: now });
      }),
    );
    render(<Library api={testApi()} current={CURRENT_RW as never} projectFromAddress="p2" />);
    await waitFor(() => expect(asked).toBe(1));
    await events.opened();
    await events.locked();
    expect(screen.queryByRole("navigation", { name: "Projects" })).toBeNull();
    release();
    expect(await screen.findByLabelText(PASSPHRASE_FIELD)).toBeTruthy();
    await flush();
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
    expect(svc.seen.sources).toBe(0);
  });

  it("a project that only the late list names is shown locked too", async () => {
    const svc = serve();
    const events = stream();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    const list = await listOut(user, () => [...projectsNow(svc), tide]);
    await events.locked();
    await list.arrive();
    expect(listed(/Tide-line interviews/)?.textContent).toMatch(/Locked/);
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    expect(listed(/Harbour survey/)?.textContent, "a project that is not encrypted is never locked").not.toMatch(/Locked/);
  });

  it("a lock, an unlock and a lock while the list is out: locked at the end", async () => {
    const svc = serve();
    const events = stream();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    const list = await listOut(user, () => projectsNow(svc));
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks).toBe(1));
    await unlockClinic(user, false);
    await events.locked();
    await list.arrive();
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    expect(field()).not.toBeNull();
  });

  it("a list asked for before a lock that failed, answered after the list read since, which says the project is open: it stays open", async () => {
    const svc = serve({ failure: () => serviceError(500, "INTERNAL", "") });
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    const list = await listOut(user, () => projectsNow(svc));
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    expect(field()).not.toBeNull();
    svc.release();
    await waitFor(() => expect(svc.seen.listsAfterFailure).toBe(1));
    expect(await screen.findByText("Ethnography at Work")).toBeTruthy();
    expect(field()).toBeNull();
    await list.arrive();
    expect(listed(/Clinic interviews/)?.textContent).not.toMatch(/Locked/);
    expect(field()).toBeNull();
    expect(screen.getByText("Ethnography at Work")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lock project" })).toBeTruthy();
  });

  it("a list that calls the project open, answered after a newer one that calls it locked: it stays locked", async () => {
    const svc = serve();
    svc.seen.unlocked = true;
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await user.click(await screen.findByRole("button", { name: /Clinic interviews/ }));
    expect(await screen.findByText("Ethnography at Work")).toBeTruthy();
    const list = await listOut(user, () => projectsNow(svc));
    // Locked in another window: only the newer list tells of it.
    svc.seen.unlocked = false;
    await user.click(screen.getByRole("button", { name: "New project" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByLabelText(PASSPHRASE_FIELD)).toBeTruthy();
    await list.arrive();
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    expect(field()).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
  });

  it("a project once found locked by a refusal, which a later list calls not encrypted: the frame that says the projects were locked, come before that list, holds for it too", async () => {
    const svc = serve();
    const events = stream();
    const notEncrypted = () => projectsNow(svc).map((p) => (p.id === "p2" ? { ...p, encrypted: false, unlocked: true } : p));
    server.use(http.get(url("/projects"), () => HttpResponse.json({ projects: notEncrypted() }), { once: true }));
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await user.click(await screen.findByRole("button", { name: /Clinic interviews/ }));
    expect(await screen.findByText("Ethnography at Work")).toBeTruthy();
    let refused = 0;
    server.use(
      http.get(url("/projects/p2/sources"), () => {
        refused++;
        return serviceError(423, "PROJECT_LOCKED", "This project is locked.");
      }),
    );
    await user.type(screen.getByLabelText("Search sources"), "x");
    await screen.findByLabelText(PASSPHRASE_FIELD);
    const list = await listOut(user, notEncrypted);
    await events.locked();
    const asked = refused;
    expect(asked).toBeGreaterThan(0);
    await list.arrive();
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    expect(field()).not.toBeNull();
    expect(refused, "the locked project's sources are not asked for").toBe(asked);
  });

  it("the list read after a lock that failed, answered after the frame that says the projects were locked: the project stays locked", async () => {
    const svc = serve({ failure: () => serviceError(500, "INTERNAL", ""), holdList: true });
    const events = stream();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    svc.release();
    await waitFor(() => expect(svc.seen.listsAfterFailure).toBe(1));
    await events.locked();
    svc.releaseList();
    await flush();
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    expect(field()).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
  });
});

describe("FR-1204: a project unlocked on this screen and locked in another window since", () => {
  /** "Clinic interviews" unlocked here, one of its sources open; then the service holds it locked, without a request from this screen. */
  async function lockedElsewhere() {
    const svc = serve();
    server.use(
      http.get(url("/zotero/sync"), () => HttpResponse.json({ links: [] })),
      http.get(url("/projects/:id/sources/:sid/watch-origin"), () => HttpResponse.json({ origins: [] })),
    );
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Ethnography at Work" }));
    expect(await screen.findByRole("region", { name: "Source details" })).toBeTruthy();
    svc.seen.unlocked = false;
    const list = await listOut(user, () => projectsNow(svc));
    await list.arrive();
    return { svc, user };
  }

  it("the next list of projects shows it locked: the unlock form, and nothing read from it", async () => {
    await lockedElsewhere();
    expect(field(), "the unlock form").not.toBeNull();
    expect(listed(/Clinic interviews/)?.textContent).toMatch(/Locked/);
    expect(screen.queryByText("Ethnography at Work")).toBeNull();
    expect(screen.queryByRole("table", { name: "Sources" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Source details" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
  });

  it("unlocked again while the sources' answer is held: 'Loading sources…', not the titles read before, and the source that was open is not open", async () => {
    const { svc, user } = await lockedElsewhere();
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    onTestFinished(() => release());
    const before = svc.seen.sources;
    server.use(
      http.get(url("/projects/p2/sources"), async () => {
        svc.seen.sources++;
        await held;
        return undefined;
      }),
    );
    await user.type(await screen.findByLabelText(PASSPHRASE_FIELD), "pw");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(svc.seen.sources).toBeGreaterThan(before));
    await flush();
    expect(field()).toBeNull();
    expect(screen.queryByText("Loading sources…")).not.toBeNull();
    expect(screen.queryByText("Ethnography at Work"), "no title read before the lock").toBeNull();
    expect(screen.queryByRole("region", { name: "Source details" })).toBeNull();
    release();
    expect(await screen.findByText("Ethnography at Work")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Source details" }), "the source that was open stays closed").toBeNull();
  });
});

/**
 * FR-1204 (2), not repaired. Every line below marked "the fault" is what the screen does today and is NOT wanted: a list
 * asked for before the one last shown should not be drawn at all, since the newer list told of everything (as FR-1149 (3)
 * has it for single answers). The repair turns each of these lines round. It is left out here because, in this order of
 * answers only, it changes at which moments words of the app are on screen (a badge, "Locked", "No projects yet.", the
 * notice of a project the address names and the library lacks), which nobody has approved yet.
 */
describe("FR-1204 (2), open: a list asked for before the one last shown, answered after it, is still drawn", () => {
  /** A project made in another window after the older list was asked for: only the newer list names it. */
  const tide: ListedProject = { id: "p4", name: "Tide-line interviews", folder: "Tide-line interviews", encrypted: true, unlocked: true, profiles: ["gdpr"] };

  it("the older list's names and badges come back, the project only it names is added, and the projects only the newer list named are dropped", async () => {
    const svc = serve();
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    // The newer list: every read but the held one. It is put in first, so the held one (added last, once) is taken first.
    let newer = 0;
    server.use(
      http.get(url("/projects"), () => {
        newer++;
        return HttpResponse.json({ projects: [...projectsNow(svc), tide] });
      }),
    );
    // The older list: "Dissertation" under an earlier name and without its GDPR profile, no "Clinic interviews".
    const older = (): ListedProject[] => [{ ...PROJECTS.projects[0]!, name: "Dissertation draft", profiles: ["irb"] }];
    const list = await listOut(user, older);
    expect(newer, "the older list is the held one").toBe(0);
    await user.click(screen.getByRole("button", { name: "New project" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(listed(/Tide-line interviews/), "the newer list is drawn").not.toBeNull());
    await flush();
    expect(newer).toBe(1);
    expect(list.asked, "no third list").toBe(1);
    // The newer list, as drawn: this is what should stay.
    expect(within(listed(/^Dissertation/)!).queryByText("Dissertation")).not.toBeNull();
    expect(listed(/^Dissertation/)?.textContent).toMatch(/GDPR/);
    expect(listed(/Clinic interviews/)).not.toBeNull();
    expect(listed(/Harbour survey/)).toBeNull();

    await list.arrive();
    expect(newer, "nothing read since").toBe(1);
    expect(listed(/Harbour survey/), "the fault: the project only the older list names is added").not.toBeNull();
    expect(within(listed(/^Dissertation/)!).queryByText("Dissertation draft"), "the fault: the older name is back").not.toBeNull();
    expect(listed(/^Dissertation/)?.textContent, "the fault: the badge the newer list gave is gone").not.toMatch(/GDPR/);
    expect(listed(/Tide-line interviews/), "the fault: a project the newer list named is dropped").toBeNull();
    expect(listed(/Clinic interviews/), "the fault: the selected project, which the newer list named, is dropped").toBeNull();
  });
});

/**
 * FR-852, the point Ruling R933 left open; not repaired. The screen counts a lock, and reads the running transcriptions
 * again, only at the "Lock project" button. When it learns of a lock another way (here: an action refused because the
 * project was locked in another window), nothing is counted and nothing is read, so a slow earlier answer brings the
 * locked project's line back, and a line it had stays, until the next read. Every line below marked "the fault" is what
 * the screen does today and is NOT wanted; the mend (count the lock and send the read where the screen marks a project
 * locked) turns each of them round. It is left out because it changes at which moments a line of the app, and the notice
 * of a private copy beside it, are on screen, which nobody has approved yet.
 */
describe("FR-852, open (R933): a lock learned from a refusal is not counted and sends no read of the running transcriptions", () => {
  const STATE = { open: true, ...CURRENT_RW, integrityWarnings: [], projectWarnings: {} };
  const jobsAnswer = (transcriptions: unknown[]) => ({ workerReady: true, imports: [], proxyFailures: [], ocrFailures: [], transcriptions });
  const line = () => screen.getByRole("status", { name: "Background jobs" }).textContent;
  const unlockHandler = () => http.post(url("/projects/:id/unlock"), () => HttpResponse.json({ unlocked: true }));
  /** Locked elsewhere (another window): from now on the project's sources are refused; one letter typed asks for them. */
  async function learnLockFromRefusal(user: ReturnType<typeof userEvent.setup>) {
    server.use(http.get(url("/projects/p2/sources"), () => serviceError(423, "PROJECT_LOCKED", "This project is locked.")));
    await user.type(screen.getByLabelText("Search sources"), "x");
    expect(await screen.findByLabelText(PASSPHRASE_FIELD)).toBeTruthy();
  }

  it("a read sent when the screen opens and answered after the refusal, listing the locked project's run, brings its line back beside the unlock form (after the button it shows no line)", async () => {
    let releaseFirst = () => {};
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    onTestFinished(() => releaseFirst());
    let reads = 0;
    server.use(
      http.get(url("/jobs"), async () => {
        reads++;
        // Every later read is answered as the service answers for a locked project: it lists nothing.
        if (reads > 1) return HttpResponse.json(jobsAnswer([]));
        await firstHeld;
        return HttpResponse.json(jobsAnswer([{ jobId: "j1", projectId: "p2", status: "running", progress: 0.05 }]));
      }),
      unlockHandler(),
      ...libraryHandlers(),
    );
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await learnLockFromRefusal(user);
    await flush();
    expect(line(), "no line before the earlier read answers").toBe("");
    expect(reads, "the fault: no read was sent when the lock was learned").toBe(1);
    releaseFirst();
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD), "the unlock form is shown").not.toBeNull();
    expect(line(), "the fault: the locked project's line is back").toBe("Transcribing recordings 5/100");
    expect(reads, "the fault: still no read").toBe(1);
  });

  it("a line made by an event stays beside the unlock form after the refusal (after the button it goes)", async () => {
    let reads = 0;
    const ev = sseAttempts(() => [
      { type: "library.state", data: STATE },
      { type: "job.progress", data: { kind: "transcription", jobId: "j1", projectId: "p2", done: 5, total: 100, finished: false } },
    ]);
    server.use(
      ev.handler,
      http.get(url("/jobs"), () => {
        reads++;
        return HttpResponse.json(jobsAnswer([]));
      }),
      unlockHandler(),
      ...libraryHandlers(),
    );
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    expect(await screen.findByText(/Transcribing recordings 5\/100/)).toBeTruthy();
    await unlockClinic(user);
    await flush();
    expect(line()).toBe("Transcribing recordings 5/100");
    const before = reads;
    expect(before, "read at the open only: an unlock sends no read").toBe(1);
    expect(ev.attempts(), "the event stream opened once").toBe(1);
    await learnLockFromRefusal(user);
    await flush();
    expect(screen.queryByLabelText(PASSPHRASE_FIELD), "the unlock form is shown").not.toBeNull();
    expect(line(), "the fault: the locked project's line is still there").toBe("Transcribing recordings 5/100");
    expect(reads, "the fault: no read was sent when the lock was learned").toBe(before);
  });
});
