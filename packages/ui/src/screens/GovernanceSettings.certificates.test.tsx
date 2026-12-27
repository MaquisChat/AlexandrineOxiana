/**
 * FR-770 (R705 a, b): the Retention card lists the project's destruction certificates (GET …/retention/certificates),
 * newest first, each drawn with the same reading as a certificate just made: what was destroyed and when, the backups
 * at the destruction and each later change in the sentences of backupsStatusText with their dates, the files'
 * disagreement with the audit log, the file. "Copy the reading" copies the plain-text reading (certificateReadingText).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { eventInstant } from "@ao/core/dates";
import { certificateReadingText } from "@ao/shared";
import { makeApi, server, url, useMsw } from "../test/msw-governance";
import { GovernanceSettings } from "./GovernanceSettings";

useMsw();

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

const PID = "0190f0f0-0000-7000-8000-000000000001";
const OTHER = "0190f0f0-0000-7000-8000-000000000002";
const DIR = "Projects/Field/retention";

/** The literal fixture of packages/library/src/destruction-reading.test.ts (today's destroyRaw), as the route lists it. */
const TODAY_ORIGINAL = {
  formatVersion: 1,
  kind: "destruction-certificate",
  projectId: "01a22ffc-01ea-7e27-b20a-7a432b7d8b02",
  at: "2026-12-02T10:15:00.000Z",
  actor: "Dr. Ana Ruiz",
  rule: { rawDataDestroyAfter: "2026-12-01" },
  method: "overwrite-then-unlink",
  includeDerived: false,
  assets: [
    {
      assetId: "01a22ffc-0216-7ed9-b6b3-ae4f504f1240",
      sourceId: "01a22ffc-020d-75be-9958-e90d8867893c",
      role: "original",
      kind: "audio",
      path: "Projects/Py1vmw/Sources/2026-11-10 Smith - Interview one [f29w]/original/2026-11-10 Smith - Interview one.mp3",
      sha256: "ac0562bba4a57c6841cba10249e90ffc9895458763fae6885c9ee74fdce5ec90",
      bytes: 3,
      encrypted: false,
    },
  ],
  trashedCopies: [],
  backups: { status: "pending", containing: ["Backups/Py1vmw - backup - modified 2026-11-10 0930.zip"], deleted: [] },
  oldCopies: { status: "none", notDestroyed: [], note: "Old copies of the library left by a move: none known to this computer." },
  notice: "Each file was overwritten with zeros and then deleted.",
};
const TODAY_AMENDMENT = {
  formatVersion: 1,
  kind: "destruction-certificate-amendment",
  projectId: "01a22ffc-01ea-7e27-b20a-7a432b7d8b02",
  certificate: "destruction-2026-12-02 1015.json",
  certificateSha256: "3b56c2d52ec9cda76fabaed26d6bea006e62a75f63be14b92b8e9c0ecb07d6c9",
  number: 1,
  at: "2026-12-02T10:15:00.000Z",
  backups: { removed: [], noLongerPresent: [], notRemoved: [], freshBackup: "Backups/x.zip", outstanding: [], status: "deleted" },
};
const TODAY = {
  certificateFile: `${DIR}/destruction-2026-12-02 1015.json`,
  certificateSha256: "3b56c2d52ec9cda76fabaed26d6bea006e62a75f63be14b92b8e9c0ecb07d6c9",
  verified: true,
  original: TODAY_ORIGINAL,
  certificate: { ...TODAY_ORIGINAL, backups: { status: "deleted", containing: TODAY_ORIGINAL.backups.containing, deleted: TODAY_ORIGINAL.backups.containing } },
  amendments: [{ file: `${DIR}/destruction-2026-12-02 1015.amendment-1.json`, sha256: "0".repeat(64), verified: true, content: TODAY_AMENDMENT }],
  status: "deleted",
  outstanding: [],
};
/** An older build's certificate (before amendments): its status written in place, not recorded in the audit log's form. */
const OLDER_ORIGINAL = {
  kind: "destruction-certificate",
  projectId: PID,
  at: "2026-03-01T08:00:00.000Z",
  actor: "د. نادية حداد",
  assets: [{ assetId: "a9" }, { assetId: "a8" }],
  backups: { status: "deleted", containing: ["Backups/old.zip"], deleted: ["Backups/old.zip"] },
  notice: "Each file was overwritten with zeros and then deleted.",
};
const OLDER = { certificateFile: `${DIR}/destruction-2026-03-01 0800.json`, verified: false, original: OLDER_ORIGINAL, certificate: OLDER_ORIGINAL, amendments: [], status: "deleted", outstanding: [] };

const PENDING = "Backups holding them: at least one listed backup is still to be removed; the app will try again.";
const DELETED = "Backups holding them: none is left that holds them; the app removed each one that did.";
const LAST = "This is a reading of the certificate, not the certificate itself.";
const VERIFIED = "This certificate matches the project's audit log.";
const UNCONFIRMED =
  "This certificate is not confirmed by the project's audit log. It may come from an older version of the app, or the file may have been put in the folder by hand.";
const INHERITED = "This certificate comes from the project this one was restored from.";

function serve(pid: string, certificates: () => Response | Promise<Response>, due: unknown[] = []) {
  const asked: Request[] = [];
  server.use(
    http.get(url(`/projects/${pid}/governance`), () => HttpResponse.json({ yaml: "encryption:\n  atRest: optional\n", sha256: "a".repeat(64), violations: [] })),
    http.get(url(`/projects/${pid}/protocol/documents`), () => HttpResponse.json({ documents: [] })),
    http.get(url(`/projects/${pid}/retention`), () => HttpResponse.json({ destroyAfter: "2026-01-01", due })),
    http.get(url(`/projects/${pid}/retention/certificates`), ({ request }) => {
      asked.push(request);
      return certificates();
    }),
  );
  return asked;
}

function held() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  onTestFinished(() => release());
  return { gate, release };
}

const list = () => screen.getByRole("region", { name: "Destruction certificates" });
const items = () => within(list()).queryAllByRole("region");
const lines = (item: HTMLElement) => within(item).getAllByRole("listitem").map((li) => li.textContent);

describe("the project's destruction certificates (FR-770, R705)", () => {
  it("lists every certificate from the route, newest first, each with its reading; an older build's certificate gets the reading too", async () => {
    serve(PID, () => HttpResponse.json({ certificates: [OLDER, TODAY] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(2));
    const [first, second] = items();
    expect(first!.getAttribute("aria-labelledby")).toBeTruthy();
    expect(within(first!).getByRole("heading").textContent).toBe("Destruction certificate destruction-2026-12-02 1015.json");
    expect(within(second!).getByRole("heading").textContent).toBe("Destruction certificate destruction-2026-03-01 0800.json");
    expect(first!.textContent).toContain("1 file destroyed on 2026-12-02T10:15:00.000Z UTC by Dr. Ana Ruiz.");
    expect(lines(first!)).toEqual([`2026-12-02T10:15:00.000Z UTC — ${PENDING}`, `2026-12-02T10:15:00.000Z UTC — ${DELETED}`]);
    expect(first!.textContent).toContain(`Saved as ${DIR}/destruction-2026-12-02 1015.json`);
    expect(second!.textContent).toContain("2 files destroyed on 2026-03-01T08:00:00.000Z UTC by د. نادية حداد.");
    expect(lines(second!)).toEqual([`2026-03-01T08:00:00.000Z UTC — ${DELETED}`]);
    // Outside text through UserText.
    expect(within(second!).getByText("د. نادية حداد").getAttribute("dir")).toBe("auto");
  });

  it("an empty list says so in one sentence under the heading", async () => {
    serve(PID, () => HttpResponse.json({ certificates: [] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    expect(await within(await screen.findByRole("region", { name: "Destruction certificates" })).findByText("No destruction certificate has been written for this project.")).toBeTruthy();
  });

  it("the files' disagreement with the audit log is shown in the route's words, through UserText", async () => {
    const problem = 'The destruction certificate "destruction-2026-12-02 1015.json" is not the file the audit log recorded at the destruction: it was changed afterwards.';
    serve(PID, () => HttpResponse.json({ certificates: [{ ...TODAY, verified: false, problem }] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    const shown = await screen.findByText(problem);
    expect(shown.getAttribute("dir")).toBe("auto");
    expect(within(list()).getByText(problem)).toBe(shown);
  });

  it("loading says Checking…; a failed read says so with Try again; a double click sends one request; the next answer is shown", async () => {
    const h = held();
    let n = 0;
    const asked = serve(PID, async () => {
      n += 1;
      if (n === 1) return HttpResponse.json({ error: { code: "INTERNAL", message: "Something failed." } }, { status: 500 });
      await h.gate;
      return HttpResponse.json({ certificates: [TODAY] });
    });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    const alert = await within(await screen.findByRole("region", { name: "Destruction certificates" })).findByRole("alert");
    expect(alert.textContent).toBe("The destruction certificates could not be read.");
    const again = within(list()).getByRole("button", { name: "Try again" });
    fireEvent.click(again);
    fireEvent.click(again);
    await waitFor(() => expect(within(list()).getByRole("status").textContent).toBe("Checking…"));
    expect(asked).toHaveLength(2);
    h.release();
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(within(list()).queryByRole("alert")).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it("an answer that arrives after the project changed is dropped", async () => {
    const h = held();
    const first = serve(PID, async () => {
      await h.gate;
      return HttpResponse.json({ certificates: [TODAY] });
    });
    const other = serve(OTHER, () => HttpResponse.json({ certificates: [] }));
    const api = makeApi();
    const view = render(<GovernanceSettings api={api} projectId={PID} />);
    await waitFor(() => expect(within(list()).getByRole("status").textContent).toBe("Checking…"));
    view.rerender(<GovernanceSettings api={api} projectId={OTHER} />);
    const otherList = await screen.findByRole("region", { name: "Destruction certificates" });
    await within(otherList).findByText("No destruction certificate has been written for this project.");
    expect(other).toHaveLength(1);
    // The first project's read was cancelled: its answer, released now, has nowhere to go.
    expect(first).toHaveLength(1);
    expect(first[0]!.signal.aborted).toBe(true);
    h.release();
    expect(within(list()).getByText("No destruction certificate has been written for this project.")).toBeTruthy();
    expect(screen.queryByText(/Dr\. Ana Ruiz/)).toBeNull();
  });

  it("a locked project: no certificate is read or shown; locked after being shown, nothing of it stays, and unlocked it is read again", async () => {
    const asked = serve(PID, () => HttpResponse.json({ certificates: [TODAY] }));
    const why = "This project is locked, so its rules cannot be changed until it is unlocked.";
    const api = makeApi();
    const view = render(<GovernanceSettings api={api} projectId={PID} readOnlyReason={why} projectLocked />);
    await within(await screen.findByRole("region", { name: "Retention and destruction" })).findByText("Nothing is due for destruction.");
    expect(screen.queryByRole("region", { name: "Destruction certificates" })).toBeNull();
    expect(asked).toHaveLength(0);
    view.rerender(<GovernanceSettings api={api} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(asked).toHaveLength(1);
    view.rerender(<GovernanceSettings api={api} projectId={PID} readOnlyReason={why} projectLocked />);
    expect(screen.queryByRole("region", { name: "Destruction certificates" })).toBeNull();
    expect(screen.queryByText(/Dr\. Ana Ruiz/)).toBeNull();
    view.rerender(<GovernanceSettings api={api} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(asked).toHaveLength(2);
  });

  it("a certificate just made by Destroy permanently appears in the list at once, once, with focus on its heading", async () => {
    serve(PID, () => HttpResponse.json({ certificates: [OLDER] }), [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }]);
    server.use(
      http.post(url(`/projects/${PID}/retention/destroy`), () =>
        HttpResponse.json({ certificateFile: TODAY.certificateFile, certificate: TODAY.certificate, original: TODAY.original, amendments: TODAY.amendments, status: "deleted" }),
      ),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    const user = userEvent.setup();
    const ret = screen.getByRole("region", { name: "Retention and destruction" });
    await within(ret).findByText("Interview");
    await user.click(within(ret).getByRole("button", { name: "Destroy raw data" }));
    const dialog = screen.getByRole("dialog", { name: "Destroy raw data" });
    await user.type(within(dialog).getByRole("textbox", { name: /Type destroy to confirm/ }), "destroy");
    await user.click(within(dialog).getByRole("button", { name: "Destroy permanently" }));
    await waitFor(() => expect(items()).toHaveLength(2));
    expect(items().map((i) => within(i).getByRole("heading").textContent)).toEqual([
      "Destruction certificate destruction-2026-12-02 1015.json",
      "Destruction certificate destruction-2026-03-01 0800.json",
    ]);
    expect(screen.getAllByRole("region", { name: "Destruction certificate destruction-2026-12-02 1015.json" })).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(within(items()[0]!).getByRole("heading")));
  });

  it("Copy the reading copies exactly the reading and says so; a failing clipboard says the failure sentence; two certificates have two distinguishable buttons", async () => {
    serve(PID, () => HttpResponse.json({ certificates: [OLDER, TODAY] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(2));
    const user = userEvent.setup(); // installs its own clipboard: stubbed after it
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const copyToday = screen.getByRole("button", { name: "Copy the reading Destruction certificate destruction-2026-12-02 1015.json" });
    const copyOlder = screen.getByRole("button", { name: "Copy the reading Destruction certificate destruction-2026-03-01 0800.json" });
    expect(copyToday).not.toBe(copyOlder);
    await user.click(copyToday);
    await within(items()[0]!).findByText("The reading was copied.");
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]![0]).toBe(
      [
        "1 file destroyed on 2026-12-02T10:15:00.000Z UTC by Dr. Ana Ruiz.",
        `2026-12-02T10:15:00.000Z UTC — ${PENDING}`,
        `2026-12-02T10:15:00.000Z UTC — ${DELETED}`,
        `Saved as ${DIR}/destruction-2026-12-02 1015.json`,
        VERIFIED,
        LAST,
      ].join("\n"),
    );
    expect(writeText.mock.calls[0]![0]).toBe(certificateReadingText(TODAY, eventInstant));
    expect(writeText.mock.calls[0]![0].split("\n")[0]).toBe("1 file destroyed on 2026-12-02T10:15:00.000Z UTC by Dr. Ana Ruiz.");
    expect(within(items()[1]!).queryByText("The reading was copied.")).toBeNull();
    writeText.mockRejectedValueOnce(new Error("denied"));
    await user.click(copyOlder);
    await within(items()[1]!).findByText("The reading could not be copied. Select it and copy it by hand.");
    expect(writeText.mock.calls[1]![0]).toBe(
      ["2 files destroyed on 2026-03-01T08:00:00.000Z UTC by د. نادية حداد.", `2026-03-01T08:00:00.000Z UTC — ${DELETED}`, `Saved as ${DIR}/destruction-2026-03-01 0800.json`, UNCONFIRMED, LAST].join("\n"),
    );
  });

  it("FR-807 (1): a certificate whose times are not whole instants ending in Z shows and copies them as written, without the word", async () => {
    const odd = {
      ...TODAY,
      original: { ...TODAY_ORIGINAL, at: "2026-12-02 10:15" },
      certificate: { ...TODAY.certificate, at: "2026-12-02 10:15" },
      amendments: [{ ...TODAY.amendments[0]!, content: { ...TODAY_AMENDMENT, at: "2026-12-02T11:15:00+01:00" } }],
    };
    serve(PID, () => HttpResponse.json({ certificates: [odd] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    const item = items()[0]!;
    expect(item.textContent).toContain("1 file destroyed on 2026-12-02 10:15 by Dr. Ana Ruiz.");
    expect(lines(item)).toEqual([`2026-12-02 10:15 — ${PENDING}`, `2026-12-02T11:15:00+01:00 — ${DELETED}`]);
    expect([...item.querySelectorAll("time")].map((t) => t.getAttribute("datetime"))).toEqual(["2026-12-02 10:15", "2026-12-02T11:15:00+01:00"]);
    expect(item.textContent).not.toContain("UTC");
    const user = userEvent.setup();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(within(item).getByRole("button", { name: /Copy the reading/ }));
    await within(item).findByText("The reading was copied.");
    expect(writeText.mock.calls[0]![0]).toBe(
      ["1 file destroyed on 2026-12-02 10:15 by Dr. Ana Ruiz.", `2026-12-02 10:15 — ${PENDING}`, `2026-12-02T11:15:00+01:00 — ${DELETED}`, `Saved as ${DIR}/destruction-2026-12-02 1015.json`, VERIFIED, LAST].join("\n"),
    );
  });

  it("a code this version does not know is shown and copied as itself", async () => {
    const newer = { ...TODAY, amendments: [{ ...TODAY.amendments[0]!, content: { ...TODAY_AMENDMENT, backups: { status: "kept-offsite" } } }] };
    serve(PID, () => HttpResponse.json({ certificates: [newer] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(lines(items()[0]!)[1]).toBe("2026-12-02T10:15:00.000Z UTC — Backups holding them: the app cannot tell how they stand. (kept-offsite)");
    const user = userEvent.setup();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(within(items()[0]!).getByRole("button", { name: /^Copy the reading/ }));
    await within(items()[0]!).findByText("The reading was copied.");
    expect(writeText.mock.calls[0]![0].split("\n")[2]).toBe("2026-12-02T10:15:00.000Z UTC — Backups holding them: the app cannot tell how they stand. (kept-offsite)");
  });
  // ---- R706 (the fix round) ----

  async function destroyNow() {
    const user = userEvent.setup();
    const ret = await screen.findByRole("region", { name: "Retention and destruction" });
    await within(ret).findByText("Interview");
    await user.click(within(ret).getByRole("button", { name: "Destroy raw data" }));
    const dialog = screen.getByRole("dialog", { name: "Destroy raw data" });
    await user.type(within(dialog).getByRole("textbox", { name: /Type destroy to confirm/ }), "destroy");
    await user.click(within(dialog).getByRole("button", { name: "Destroy permanently" }));
  }
  const DESTROYED = { certificateFile: TODAY.certificateFile, certificate: TODAY.certificate, original: TODAY.original, amendments: TODAY.amendments, status: "deleted" };

  it("I1: a destroy answer that arrives while the project is locked is dropped; at the unlock the certificate comes only through the list", async () => {
    const answer = held();
    const unlockRead = held();
    let reads = 0;
    const asked = serve(
      PID,
      async () => {
        reads += 1;
        if (reads === 1) return HttpResponse.json({ certificates: [] });
        await unlockRead.gate;
        return HttpResponse.json({ certificates: [TODAY] });
      },
      [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }],
    );
    server.use(
      http.post(url(`/projects/${PID}/retention/destroy`), async () => {
        await answer.gate;
        return HttpResponse.json(DESTROYED);
      }),
    );
    const why = "This project is locked, so its rules cannot be changed until it is unlocked.";
    const api = makeApi();
    const view = render(<GovernanceSettings api={api} projectId={PID} />);
    await within(await screen.findByRole("region", { name: "Destruction certificates" })).findByText("No destruction certificate has been written for this project.");
    await destroyNow();
    // Locked while the answer is out; then the answer arrives.
    view.rerender(<GovernanceSettings api={api} projectId={PID} readOnlyReason={why} projectLocked />);
    answer.release();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Destroy permanently" })).toBeNull());
    expect(screen.queryByText(/Dr\. Ana Ruiz/)).toBeNull();
    // Unlocked, the list is read again and held: nothing of the dropped answer is shown, and nothing takes the focus.
    view.rerender(<GovernanceSettings api={api} projectId={PID} />);
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(within(list()).getByText("Checking…")).toBeTruthy();
    expect(items()).toHaveLength(0);
    expect(screen.queryByText(/Dr\. Ana Ruiz/)).toBeNull();
    expect(document.activeElement?.tagName).not.toBe("H4");
    // The list answers: the certificate is shown from it, like any other.
    unlockRead.release();
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(within(items()[0]!).getByRole("heading").textContent).toBe("Destruction certificate destruction-2026-12-02 1015.json");
    expect(document.activeElement).not.toBe(within(items()[0]!).getByRole("heading"));
  });

  it("Minor 1: when the list read finishes after the destroy answer and holds that file, the certificate is shown exactly once", async () => {
    const first = held();
    serve(
      PID,
      async () => {
        await first.gate;
        return HttpResponse.json({ certificates: [OLDER, TODAY] });
      },
      [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }],
    );
    server.use(http.post(url(`/projects/${PID}/retention/destroy`), () => HttpResponse.json(DESTROYED)));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await destroyNow();
    await waitFor(() => expect(items()).toHaveLength(1));
    first.release();
    await waitFor(() => expect(items().map((i) => within(i).getByRole("heading").textContent)).toContain("Destruction certificate destruction-2026-03-01 0800.json"));
    expect(items().map((i) => within(i).getByRole("heading").textContent)).toEqual([
      "Destruction certificate destruction-2026-12-02 1015.json",
      "Destruction certificate destruction-2026-03-01 0800.json",
    ]);
    expect(screen.getAllByRole("region", { name: "Destruction certificate destruction-2026-12-02 1015.json" })).toHaveLength(1);
  });

  it("I2: each certificate has one line on its standing: confirmed; not confirmed, as a notice and not an alert; or the route's problem alone", async () => {
    const problem = 'The destruction certificate "destruction-2026-01-05 0900.json" is not the file the audit log recorded at the destruction: it was changed afterwards.';
    const CHANGED = { ...TODAY, certificateFile: `${DIR}/destruction-2026-01-05 0900.json`, original: { ...TODAY_ORIGINAL, at: "2026-01-05T09:00:00.000Z" }, certificate: { ...TODAY.certificate, at: "2026-01-05T09:00:00.000Z" }, verified: false, problem };
    serve(PID, () => HttpResponse.json({ certificates: [OLDER, TODAY, CHANGED] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(3));
    const [today, older, changed] = items(); // newest first
    expect(within(today!).getByText(VERIFIED)).toBeTruthy();
    expect(within(today!).queryByText(UNCONFIRMED)).toBeNull();
    const notice = within(older!).getByText(UNCONFIRMED);
    expect(notice.className).toBe("ao-hint");
    expect(notice.closest("[role=alert]")).toBeNull();
    expect(within(older!).queryByRole("alert")).toBeNull();
    expect(within(older!).queryByText(VERIFIED)).toBeNull();
    expect(within(changed!).getByText(problem)).toBeTruthy();
    expect(within(changed!).queryByText(VERIFIED)).toBeNull();
    expect(within(changed!).queryByText(UNCONFIRMED)).toBeNull();
    const user = userEvent.setup();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(within(older!).getByRole("button", { name: /^Copy the reading/ }));
    await within(older!).findByText("The reading was copied.");
    expect(writeText.mock.calls[0]![0].split("\n").at(-2)).toBe(UNCONFIRMED);
  });

  it("I2: an amendment the route does not mark verified is not read out as a dated fact on the screen (the copy: destruction.test.ts)", async () => {
    const problem = 'An amendment to the destruction certificate ("destruction-2026-12-02 1015.amendment-1.json") is not the file the audit log recorded: it was changed afterwards.';
    const tampered = { ...TODAY, problem, amendments: [{ ...TODAY.amendments[0]!, verified: false }] };
    serve(PID, () => HttpResponse.json({ certificates: [tampered] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(lines(items()[0]!)).toEqual([`2026-12-02T10:15:00.000Z UTC — ${PENDING}`]);
    expect(items()[0]!.textContent).not.toContain(DELETED);
    expect(within(items()[0]!).getByText(problem)).toBeTruthy();
  });

  // R709 (option b): the certificate just made has no standing line until the list, read again once after the destroy
  // answer, says what the route's verification found.
  /** The list: first read answers `first`; every later read waits for its own gate, then gives `then()`. */
  function serveReread(first: unknown[], then: () => Response) {
    const gates: Array<ReturnType<typeof held>> = [];
    const asked = serve(
      PID,
      async () => {
        if (asked.length === 1) return HttpResponse.json({ certificates: first });
        const g = held();
        gates.push(g);
        await g.gate;
        return then();
      },
      [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }],
    );
    server.use(http.post(url(`/projects/${PID}/retention/destroy`), () => HttpResponse.json(DESTROYED)));
    return { asked, gates };
  }
  const standingOf = (item: HTMLElement) => [VERIFIED, UNCONFIRMED].filter((t) => within(item).queryByText(t) !== null);
  const installClipboard = () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    return writeText;
  };

  it("R709: just made, it has no standing line and copies none until the one re-read answers; then the route's line, drawn once, focus unchanged", async () => {
    const { asked, gates } = serveReread([OLDER], () => HttpResponse.json({ certificates: [OLDER, TODAY] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(asked).toHaveLength(1);
    await destroyNow();
    await waitFor(() => expect(items()).toHaveLength(2));
    const made = items()[0]!;
    const heading = within(made).getByRole("heading");
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(standingOf(made)).toEqual([]);
    expect(within(made).getByText("Checking…")).toBeTruthy();
    const writeText = installClipboard();
    fireEvent.click(within(made).getByRole("button", { name: /^Copy the reading/ }));
    await within(made).findByText("The reading was copied.");
    const before = writeText.mock.calls[0]![0].split("\n");
    expect(before.at(-2)).toBe(`Saved as ${DIR}/destruction-2026-12-02 1015.json`);
    expect(before).not.toContain(VERIFIED);
    expect(before).not.toContain(UNCONFIRMED);
    gates[0]!.release();
    await waitFor(() => expect(within(items()[0]!).queryByText(VERIFIED)).not.toBeNull());
    expect(items()).toHaveLength(2);
    expect(screen.getAllByRole("region", { name: "Destruction certificate destruction-2026-12-02 1015.json" })).toHaveLength(1);
    expect(items()[0]).toBe(made);
    expect(within(made).getByRole("heading")).toBe(heading);
    expect(document.activeElement).toBe(heading);
    expect(within(made).queryByText("Checking…")).toBeNull();
    expect(asked).toHaveLength(2);
    fireEvent.click(within(made).getByRole("button", { name: /^Copy the reading/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText.mock.calls[1]![0].split("\n").at(-2)).toBe(VERIFIED);
  });

  it("R709: when the route answers that the just-made file is not verified, the not-confirmed sentence is shown", async () => {
    const { gates } = serveReread([], () => HttpResponse.json({ certificates: [{ ...TODAY, verified: false }] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await within(await screen.findByRole("region", { name: "Destruction certificates" })).findByText("No destruction certificate has been written for this project.");
    await destroyNow();
    await waitFor(() => expect(gates).toHaveLength(1));
    expect(standingOf(items()[0]!)).toEqual([]);
    gates[0]!.release();
    await waitFor(() => expect(standingOf(items()[0]!)).toEqual([UNCONFIRMED]));
    expect(items()).toHaveLength(1);
  });

  it("R709: a failed re-read keeps the certificate just made without a standing line; Try again brings it", async () => {
    let fail = true;
    const { asked, gates } = serveReread([], () =>
      fail ? HttpResponse.json({ error: { code: "INTERNAL", message: "Something failed." } }, { status: 500 }) : HttpResponse.json({ certificates: [TODAY] }),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await within(await screen.findByRole("region", { name: "Destruction certificates" })).findByText("No destruction certificate has been written for this project.");
    await destroyNow();
    await waitFor(() => expect(gates).toHaveLength(1));
    gates[0]!.release();
    expect((await within(list()).findByRole("alert")).textContent).toBe("The destruction certificates could not be read.");
    expect(items()).toHaveLength(1);
    expect(standingOf(items()[0]!)).toEqual([]);
    expect(within(items()[0]!).queryByText("Checking…")).toBeNull();
    fail = false;
    fireEvent.click(within(list()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(gates).toHaveLength(2));
    gates[1]!.release();
    await waitFor(() => expect(standingOf(items()[0]!)).toEqual([VERIFIED]));
    expect(items()).toHaveLength(1);
    expect(asked).toHaveLength(3);
  });

  // Second look (review 2): a second destruction while the first re-read is out; "Try again" after a failed re-read.
  const SECOND_ORIGINAL = { ...TODAY_ORIGINAL, at: "2026-12-02T10:16:00.000Z", actor: "Dr. Second" };
  const SECOND = { ...TODAY, certificateFile: `${DIR}/destruction-2026-12-02 1016.json`, original: SECOND_ORIGINAL, certificate: { ...TODAY.certificate, ...SECOND_ORIGINAL, backups: TODAY.certificate.backups } };
  const headingsOf = () => items().map((i) => within(i).getByRole("heading").textContent);

  it("review 2 Minor 1: every certificate made in this visit stays shown, once, until a list answer holds it; a failed re-read hides none; focus on the newest", async () => {
    const gates: Array<ReturnType<typeof held>> = [];
    let answer: () => Response = () => HttpResponse.json({ certificates: [] });
    const asked = serve(
      PID,
      async () => {
        if (asked.length === 1) return HttpResponse.json({ certificates: [] });
        const g = held();
        gates.push(g);
        await g.gate;
        return answer();
      },
      [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }],
    );
    const answers = [DESTROYED, { ...DESTROYED, certificateFile: SECOND.certificateFile, certificate: SECOND.certificate, original: SECOND.original }];
    server.use(http.post(url(`/projects/${PID}/retention/destroy`), () => HttpResponse.json(answers.shift())));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await within(await screen.findByRole("region", { name: "Destruction certificates" })).findByText("No destruction certificate has been written for this project.");
    await destroyNow();
    await waitFor(() => expect(gates).toHaveLength(1));
    await destroyNow();
    await waitFor(() => expect(gates).toHaveLength(2));
    const both = ["Destruction certificate destruction-2026-12-02 1016.json", "Destruction certificate destruction-2026-12-02 1015.json"];
    expect(headingsOf()).toEqual(both);
    await waitFor(() => expect(document.activeElement).toBe(within(items()[0]!).getByRole("heading")));
    // The second re-read fails: neither is hidden.
    answer = () => HttpResponse.json({ error: { code: "INTERNAL", message: "Something failed." } }, { status: 500 });
    gates[0]!.release();
    gates[1]!.release();
    await within(list()).findByRole("alert");
    expect(headingsOf()).toEqual(both);
    // Try again; the list now holds both: each shown once, with the route's standing.
    answer = () => HttpResponse.json({ certificates: [TODAY, SECOND] });
    fireEvent.click(within(list()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(gates).toHaveLength(3));
    gates[2]!.release();
    await waitFor(() => expect(items().every((i) => standingOf(i).length === 1)).toBe(true));
    expect(headingsOf()).toEqual(both);
    expect(asked).toHaveLength(4);
  });

  it("review 2 Minor 2: Try again after a failed re-read keeps what is listed, shows one Checking…, and the outcome is announced", async () => {
    const gates: Array<ReturnType<typeof held>> = [];
    let answer: () => Response = () => HttpResponse.json({ error: { code: "INTERNAL", message: "Something failed." } }, { status: 500 });
    const asked = serve(
      PID,
      async () => {
        if (asked.length === 1) return HttpResponse.json({ certificates: [OLDER] });
        const g = held();
        gates.push(g);
        await g.gate;
        return answer();
      },
      [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }],
    );
    server.use(http.post(url(`/projects/${PID}/retention/destroy`), () => HttpResponse.json(DESTROYED)));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    await destroyNow();
    await waitFor(() => expect(gates).toHaveLength(1));
    gates[0]!.release();
    await within(list()).findByRole("alert");
    answer = () => HttpResponse.json({ certificates: [OLDER, TODAY] });
    fireEvent.click(within(list()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(gates).toHaveLength(2));
    // While it reads: what was listed stays, and one "Checking…".
    expect(headingsOf()).toEqual(["Destruction certificate destruction-2026-12-02 1015.json", "Destruction certificate destruction-2026-03-01 0800.json"]);
    expect(within(list()).getAllByText("Checking…")).toHaveLength(1);
    const pending = within(list()).getByText("Checking…");
    expect(pending.getAttribute("role")).toBe("status");
    gates[1]!.release();
    // The outcome is said in the same status element (announced).
    await waitFor(() => expect(pending.textContent).toBe(VERIFIED));
    expect(pending.getAttribute("role")).toBe("status");
    expect(within(list()).queryByText("Checking…")).toBeNull();
  });

  it("R709: a lock while the re-read is out drops its answer; unlocked, the list is read afresh", async () => {
    const { asked, gates } = serveReread([], () => HttpResponse.json({ certificates: [{ ...TODAY, actor: "x" }] }));
    const why = "This project is locked, so its rules cannot be changed until it is unlocked.";
    const api = makeApi();
    const view = render(<GovernanceSettings api={api} projectId={PID} />);
    await within(await screen.findByRole("region", { name: "Destruction certificates" })).findByText("No destruction certificate has been written for this project.");
    await destroyNow();
    await waitFor(() => expect(gates).toHaveLength(1));
    view.rerender(<GovernanceSettings api={api} projectId={PID} readOnlyReason={why} projectLocked />);
    expect(asked[1]!.signal.aborted).toBe(true);
    gates[0]!.release();
    expect(screen.queryByRole("region", { name: "Destruction certificates" })).toBeNull();
    expect(screen.queryByText(/Dr\. Ana Ruiz/)).toBeNull();
    view.rerender(<GovernanceSettings api={api} projectId={PID} />);
    await waitFor(() => expect(gates).toHaveLength(2));
    expect(within(list()).getByText("Checking…")).toBeTruthy();
    expect(items()).toHaveLength(0);
    gates[1]!.release();
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(standingOf(items()[0]!)).toEqual([VERIFIED]);
    expect(asked).toHaveLength(3);
  });

  it("Minor 4: the file's path, its dates, the destroyed line and the notice are drawn with UserText (dir auto)", async () => {
    serve(PID, () => HttpResponse.json({ certificates: [TODAY] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(1));
    const item = items()[0]!;
    const path = within(item).getByText(`${DIR}/destruction-2026-12-02 1015.json`);
    expect(path.getAttribute("dir")).toBe("auto");
    expect(path.closest("code")).not.toBeNull();
    const times = item.querySelectorAll("time");
    expect(times).toHaveLength(2);
    // FR-807 (1): a person reads the time with the word; the machine-read attribute keeps the stored value.
    for (const t of times) {
      expect(t.querySelector("[dir=auto]")?.textContent).toBe("2026-12-02T10:15:00.000Z UTC");
      expect(t.textContent).toBe("2026-12-02T10:15:00.000Z UTC");
      expect(t.getAttribute("datetime")).toBe("2026-12-02T10:15:00.000Z");
    }
    expect(within(item).getByText("1 file destroyed on 2026-12-02T10:15:00.000Z UTC by", { exact: false }).getAttribute("dir")).toBe("auto");
    expect(within(item).getByText(TODAY_ORIGINAL.notice).getAttribute("dir")).toBe("auto");
  });

  it("Minor 6: a certificate that came with a restored project says so, on the screen and in the copied reading", async () => {
    serve(PID, () => HttpResponse.json({ certificates: [{ ...TODAY, inheritedFrom: OTHER }, OLDER] }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await waitFor(() => expect(items()).toHaveLength(2));
    const [inherited, own] = items();
    expect(within(inherited!).getByText(INHERITED)).toBeTruthy();
    expect(within(own!).queryByText(INHERITED)).toBeNull();
    expect(inherited!.textContent).not.toContain(OTHER);
    const user = userEvent.setup();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(within(inherited!).getByRole("button", { name: /^Copy the reading/ }));
    await within(inherited!).findByText("The reading was copied.");
    expect(writeText.mock.calls[0]![0].split("\n")[1]).toBe(INHERITED);
  });
});
