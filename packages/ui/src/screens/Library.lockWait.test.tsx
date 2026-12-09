/**
 * FR-828 point 4 (round 29, stage 3): the service answers "Lock project" only once the project's work has stopped, up to
 * 2 seconds later. The screen counts the project as locked at the press, not at the answer: what was read from it goes
 * at once and the unlock form is shown, and an unlock made while the answer is still out is not undone when it arrives.
 * The stand-in service HOLDS the lock's answer until the test lets it go.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { CURRENT_RW, libraryHandlers, server, serviceError, testApi, url, useMockService } from "../test/service";
import { Library } from "./Library";

useMockService();

const PASSPHRASE_FIELD = "Passphrase or recovery code";

/** The service: the lock's answer held until `release()`; then `{ unlocked: false }`, or `failure` when given. */
function serve(o: { failure?: () => Response } = {}) {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  onTestFinished(() => release());
  const seen = { locks: 0, unlocks: 0, reads: 0 };
  server.use(
    http.get(url("/jobs"), () => {
      seen.reads++;
      return HttpResponse.json({ workerReady: true, imports: [], proxyFailures: [], ocrFailures: [], transcriptions: [] });
    }),
    http.post(url("/projects/:id/unlock"), () => {
      seen.unlocks++;
      return HttpResponse.json({ unlocked: true });
    }),
    http.post(url("/projects/:id/lock"), async () => {
      seen.locks++;
      await held;
      return o.failure ? o.failure() : HttpResponse.json({ unlocked: false });
    }),
    ...libraryHandlers(),
  );
  return { seen, release: () => release() };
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

  it("a lock request that fails: the screen stays on locked and says the lock could not be done", async () => {
    const svc = serve({ failure: () => serviceError(500, "INTERNAL", "") });
    const user = userEvent.setup();
    render(<Library api={testApi()} current={CURRENT_RW as never} />);
    await unlockClinic(user);
    await user.click(screen.getByRole("button", { name: "Lock project" }));
    await waitFor(() => expect(svc.seen.locks).toBe(1));
    svc.release();
    expect((await screen.findByRole("alert")).textContent).toBe("Locking the project could not be done.");
    expect(screen.queryByLabelText(PASSPHRASE_FIELD)).not.toBeNull();
    expect(screen.queryByText("Ethnography at Work")).toBeNull();
    expect(screen.queryByRole("button", { name: "Lock project" })).toBeNull();
  });
});
