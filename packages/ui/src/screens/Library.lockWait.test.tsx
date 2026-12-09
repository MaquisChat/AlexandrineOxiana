/**
 * FR-828 point 4 (round 29, stage 3): the service answers "Lock project" only once the project's work has stopped, up to
 * 2 seconds later. The screen counts the project as locked at the press, not at the answer: what was read from it goes
 * at once and the unlock form is shown, and an unlock made while the answer is still out is not undone when it arrives.
 * The stand-in service HOLDS the lock's answer until the test lets it go. After a lock that fails, the screen reads the
 * project list again and shows what the service holds.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { CURRENT_RW, libraryHandlers, PROJECTS, server, serviceError, testApi, url, useMockService } from "../test/service";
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
  const seen = { locks: 0, unlocks: 0, reads: 0, failed: false, listsAfterFailure: 0, unlocked: false };
  server.use(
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
