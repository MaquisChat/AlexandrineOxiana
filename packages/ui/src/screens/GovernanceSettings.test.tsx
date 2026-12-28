import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { parse } from "yaml";
import { BASE, lockedAutomation, makeApi, server, TOKEN, url, useMsw } from "../test/msw-governance";
import { backgroundApi } from "../api/background";
import { createClient } from "../api/client";
import { mockBackground } from "../test/backgroundService";
import { CAPTURE_METHODS, parseGovernanceWithWarnings } from "@ao/core/governance/schema";
import { GovernanceSettings, type GovernanceSettingsProps } from "./GovernanceSettings";
import { CAPTURE_LABEL, DEFAULTS, getPath } from "./governanceModel";
import { ACQUIRE_LABEL } from "./governanceModel";
import { FILES_BASIS_LABEL, SOCIAL_MEDIA_BASIS_LABEL, WEB_PAGE_BASIS_LABEL, GOVERNANCE_NEEDS_ENCRYPTION_REASON, GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON, GOVERNANCE_NOTE_LINES, GOVERNANCE_NOTE_UNKNOWN_TEXT, GOVERNANCE_UNMET_LINES, GOVERNANCE_UNMET_PSEUDONYM_WITH_ENCRYPTION_LINE, GOVERNANCE_UNMET_TEXT, andMoreText } from "@ao/shared";

useMsw();

const PID = "0190f0f0-0000-7000-8000-000000000001";
const SHA = "a".repeat(64);
const YAML = `# Rules reviewed by the IRB office
encryption:
  atRest: optional
protocol:
  number: IRB-2026-114
`;

interface Captured {
  puts: Array<{ body: any; ifMatch: string | null }>;
}

function serve(opts: { yaml?: string; put?: (body: any) => Response | undefined; violations?: unknown[] } = {}): Captured {
  const cap: Captured = { puts: [] };
  server.use(
    http.get(url(`/projects/${PID}/governance`), () => HttpResponse.json({ yaml: opts.yaml ?? YAML, sha256: SHA, violations: opts.violations ?? [] })),
    http.put(url(`/projects/${PID}/governance`), async ({ request }) => {
      const body = await request.json();
      cap.puts.push({ body, ifMatch: request.headers.get("if-match") });
      return opts.put?.(body) ?? HttpResponse.json({ violations: [], loosened: [], sha256: "b".repeat(64) });
    }),
    http.get(url(`/projects/${PID}/protocol/documents`), () => HttpResponse.json({ documents: [] })),
    http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: null, due: [] })),
  );
  return cap;
}

const card = (name: string) => screen.getByRole("region", { name });

async function loaded() {
  await screen.findByRole("region", { name: "Encryption" });
  // R1094: the cards are drawn, but React may still hold the effects of that render for its next task, which the 0 ms
  // timer ending the wait above can overtake on a busy runner; a field's own effect would then undo the test's first edit.
  // React's scheduler queues its tasks with setImmediate here, so one setImmediate turn (in act) lets it run them first.
  await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
}

describe("Governance settings", () => {
  it("refuses a governance.yaml over 64 KB without parsing it (R117 I7)", async () => {
    serve({ yaml: `# ${"x".repeat(70 * 1024)}\nencryption:\n  atRest: optional\n` });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/larger than 64 KB/);
  });

  it("refuses YAML that expands many aliases (R117 I7)", async () => {
    const bomb = `a: &a [x, x, x, x]\nb: &b [*a, *a, *a, *a]\nc: &c [*b, *b, *b, *b]\nd: [*c, *c, *c, *c, *c, *c]\n`;
    serve({ yaml: bomb });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/cannot be read/);
  });

  it("shows the Funder DMP section, and what HIPAA and GDPR require of vendors and cloud folders", async () => {
    serve({ yaml: "profiles: [hipaa, gdpr, dmp]\ndmp:\n  repository: Zenodo\n  formats: [csv, pdf]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const dmp = card("Data management plan");
    expect((within(dmp).getByRole("textbox", { name: "Repository" }) as HTMLInputElement).value).toBe("Zenodo");
    expect((within(dmp).getByRole("textbox", { name: "Formats" }) as HTMLInputElement).value).toBe("csv, pdf");
    expect(within(dmp).getAllByText(/Required by Funder DMP/).length).toBeGreaterThan(0);
    const proc = card("Processing location");
    expect(proc.textContent).toMatch(/HIPAA: every outside vendor needs a signed business associate agreement \(BAA\)/);
    expect(proc.textContent).toMatch(/GDPR: every outside vendor needs a data processing agreement \(DPA\)/);
    expect(card("Data residency").textContent).toMatch(/HIPAA: approved cloud-synced folders count only when at least one is listed/);
  });


  it("shows one card per control (9), each with its value", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    for (const name of [
      "Data residency",
      "Processing location",
      "Identifiability",
      "Consent and provenance",
      "Retention and destruction",
      "Audit log",
      "Encryption",
      "Sharing and export",
      "Protocol record",
    ]) {
      expect(card(name)).toBeTruthy();
    }
    expect((within(card("Encryption")).getByRole("combobox", { name: "Encryption at rest" }) as HTMLSelectElement).value).toBe("optional");
    expect((within(card("Protocol record")).getByRole("textbox", { name: "Protocol number" }) as HTMLInputElement).value).toBe("IRB-2026-114");
  });

  it("toggling HIPAA shows encryption forced to required with \"Required by HIPAA\"", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    await userEvent.setup().click(screen.getByRole("checkbox", { name: "HIPAA" }));
    const enc = card("Encryption");
    expect((within(enc).getByRole("combobox", { name: "Encryption at rest" }) as HTMLSelectElement).value).toBe("required");
    expect(within(enc).getByText("Required by HIPAA")).toBeTruthy();
    expect(within(card("Audit log")).getByText(/Required by .*HIPAA/)).toBeTruthy();
  });

  it("FR-156: a profile toggled at once after a raw edit works from the text as typed, not from the rules parsed before it", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
    const raw = screen.getByRole("textbox", { name: "governance.yaml" }) as HTMLTextAreaElement;
    // Typed in the editor, then HIPAA ticked before the editor's text is parsed again (300 ms).
    fireEvent.change(raw, { target: { value: `profiles: [gdpr]\n${YAML}` } });
    fireEvent.click(screen.getByRole("checkbox", { name: "HIPAA" }));
    const now = parse(raw.value);
    expect(now.profiles).toEqual(["gdpr", "hipaa"]);
    expect(now.encryption.atRest).toBe("required");
  });

  it("setting encryption Optional under HIPAA asks for a reason, and the PUT carries the exception, the reason and the base version", async () => {
    const cap = serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "HIPAA" }));
    await user.selectOptions(within(card("Encryption")).getByRole("combobox", { name: "Encryption at rest" }), "optional");
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    const save = within(dialog).getByRole("button", { name: "Record reason" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Laptop has full-disk encryption (IRB amendment 7)");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(save);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((within(card("Encryption")).getByRole("combobox", { name: "Encryption at rest" }) as HTMLSelectElement).value).toBe("optional");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(cap.puts).toHaveLength(1));
    const { body } = cap.puts[0]!;
    expect(body.baseSha256).toBe(SHA);
    expect(body.reason).toMatch(/full-disk encryption/);
    const saved = parse(body.yaml);
    expect(saved.profiles).toEqual(["hipaa"]);
    expect(saved.encryption.atRest).toBe("optional");
    expect(saved.exceptions).toEqual([
      { control: "encryption.atRest", value: "optional", reason: "Laptop has full-disk encryption (IRB amendment 7)", by: "Dr Ana Souza", at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/) },
    ]);
    // Comments in the file are kept.
    expect(body.yaml).toContain("# Rules reviewed by the IRB office");
    expect(await screen.findByText("Saved.")).toBeTruthy();
  });

  describe("an exception's reason and approver are kept in the rules file, which an encrypted project does not seal (R369 a)", () => {
    const NOTE = "In an encrypted project this reason and the approver's name are kept in the project's rules file, which can be read without the passphrase. Do not put a participant's name in them.";
    const exceptionDialog = async (encrypted: boolean | undefined) => {
      serve();
      render(<GovernanceSettings api={makeApi()} projectId={PID} {...(encrypted === undefined ? {} : { encrypted })} />);
      await loaded();
      const user = userEvent.setup();
      await user.click(screen.getByRole("checkbox", { name: "HIPAA" }));
      await user.selectOptions(within(card("Encryption")).getByRole("combobox", { name: "Encryption at rest" }), "optional");
      return screen.getByRole("dialog", { name: "Record a reason" });
    };

    it("encrypted: the dialog for an exception says so, tied to its reason and approver fields", async () => {
      const dialog = await exceptionDialog(true);
      const note = within(dialog).getByText(NOTE);
      expect(note.textContent).toBe(NOTE);
      expect(note.id).not.toBe("");
      for (const name of ["Reason", "Approved by"]) expect(within(dialog).getByRole("textbox", { name }).getAttribute("aria-describedby")?.split(" ")).toContain(note.id);
    });

    it.each([
      ["not encrypted", false],
      ["encryption not known", undefined],
    ])("%s: nothing is said", async (_what, encrypted) => {
      const dialog = await exceptionDialog(encrypted);
      expect(within(dialog).queryByText(NOTE)).toBeNull();
      expect(dialog.textContent).not.toMatch(/passphrase/);
      for (const name of ["Reason", "Approved by"]) expect(within(dialog).getByRole("textbox", { name }).getAttribute("aria-describedby")).toBeNull();
    });

    it("encrypted: a loosening that is not an exception writes no reason into the rules file, so the note is not shown", async () => {
      serve();
      render(<GovernanceSettings api={makeApi()} projectId={PID} encrypted />);
      await loaded();
      const user = userEvent.setup();
      await user.click(within(card("Capture methods")).getByRole("checkbox", { name: CAPTURE_LABEL.browser_capture }));
      const dialog = screen.getByRole("dialog", { name: "Record a reason" });
      expect(dialog.textContent).toMatch(/loosens the project's rules/);
      expect(within(dialog).queryByText(NOTE)).toBeNull();
    });
  });

  it("cancelling the reason leaves the stricter value", async () => {
    serve({ yaml: "profiles: [hipaa]\nencryption:\n  atRest: required\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.selectOptions(within(card("Encryption")).getByRole("combobox", { name: "Encryption at rest" }), "off");
    await user.click(within(screen.getByRole("dialog", { name: "Record a reason" })).getByRole("button", { name: "Cancel" }));
    expect((within(card("Encryption")).getByRole("combobox", { name: "Encryption at rest" }) as HTMLSelectElement).value).toBe("required");
  });

  it("a 409 says the rules changed elsewhere, offers a reload, and keeps the edits", async () => {
    serve({ put: () => HttpResponse.json({ error: { code: "CONFLICT", message: "The rules changed since you opened them." } }, { status: 409 }) });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const num = within(card("Protocol record")).getByRole("textbox", { name: "Protocol number" });
    await user.clear(num);
    await user.type(num, "IRB-2026-200");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/changed elsewhere — reload/);
    expect(within(alert).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect((within(card("Protocol record")).getByRole("textbox", { name: "Protocol number" }) as HTMLInputElement).value).toBe("IRB-2026-200");
  });

  it("R555 3: a save refused because the library was closed shows that answer's own sentence, never “changed elsewhere”, and keeps the edits", async () => {
    const closed = "That library has been closed, so nothing was changed.";
    serve({ put: () => HttpResponse.json({ error: { code: "LIBRARY_CLOSED", message: closed } }, { status: 409 }) });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const num = within(card("Protocol record")).getByRole("textbox", { name: "Protocol number" });
    await user.clear(num);
    await user.type(num, "IRB-2026-201");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(closed);
    expect(alert.textContent).not.toMatch(/changed elsewhere/);
    expect(within(alert).queryByRole("button", { name: "Reload" })).toBeNull();
    expect((within(card("Protocol record")).getByRole("textbox", { name: "Protocol number" }) as HTMLInputElement).value).toBe("IRB-2026-201");
  });

  it("shows violations from the save inline on their control's card", async () => {
    serve({ put: () => HttpResponse.json({ violations: [{ control: "sharing.locationMetadata", required: "strip", actual: "keep", profile: "hipaa" }], loosened: [], sha256: "c".repeat(64) }) });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.selectOptions(within(card("Sharing and export")).getByRole("combobox", { name: "Location metadata in shared copies" }), "strip");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await within(card("Sharing and export")).findByText(/HIPAA requires "strip"/)).toBeTruthy();
  });

  it("a refusal that needs a reason (raw edit) opens the reason dialog and saves with it", async () => {
    const cap = serve({
      put: (b) => (b.reason ? undefined : HttpResponse.json({ error: { code: "VALIDATION", message: "This change loosens the project's rules, so it needs a reason: audit.enabled is looser than before" } }, { status: 400 })),
    });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "View governance.yaml" }));
    const raw = screen.getByRole("textbox", { name: "governance.yaml" }) as HTMLTextAreaElement;
    expect(raw.value).toBe(YAML);
    fireEvent.change(raw, { target: { value: `${YAML}audit:\n  enabled: false\n` } });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = await screen.findByRole("dialog", { name: "Record a reason" });
    expect(dialog.textContent).toMatch(/audit.enabled is looser than before/);
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Pilot without participants");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Ana");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    await waitFor(() => expect(cap.puts).toHaveLength(2));
    expect(cap.puts[1]!.body.reason).toMatch(/Pilot without participants/);
    expect(cap.puts[1]!.body.yaml).toContain("enabled: false");
  });

  it("shows a result for each dropped protocol document, including the refused ones", async () => {
    serve();
    server.use(
      http.post(url(`/projects/${PID}/protocol/documents`), () =>
        HttpResponse.json({
          results: [
            { file: "letter.pdf", outcome: "added", document: { name: "letter.pdf", bytes: 10, encrypted: false } },
            { file: "tool.exe", outcome: "failed", reason: "Only a PDF, Word, OpenDocument, plain text or an image can be added as a protocol document." },
          ],
          documents: [{ name: "letter.pdf", bytes: 10, encrypted: false }],
        }),
      ),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const f = (n: string) => Object.assign(new File(["x"], n), { path: `/Users/ana/${n}` });
    fireEvent.drop(within(card("Protocol record")).getByText(/Drop approval documents here/), { dataTransfer: { files: [f("letter.pdf"), f("tool.exe")], types: ["Files"] } });
    const results = await within(card("Protocol record")).findByRole("list", { name: "Results of the last drop" });
    expect(results.textContent).toMatch(/letter\.pdf: added/);
    expect(results.textContent).toMatch(/tool\.exe: not added — Only a PDF/);
  });

  it("attaches protocol approval documents dropped on the protocol record", async () => {
    serve();
    let posted: any;
    server.use(
      http.post(url(`/projects/${PID}/protocol/documents`), async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({
          results: [{ file: "IRB approval letter.pdf", outcome: "added", document: { name: "IRB approval letter.pdf", bytes: 2048, encrypted: true } }],
          documents: [{ name: "IRB approval letter.pdf", bytes: 2048, encrypted: true }],
        });
      }),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const zone = within(card("Protocol record")).getByText(/Drop approval documents here/);
    const file = Object.assign(new File(["%PDF"], "IRB approval letter.pdf"), { path: "/Users/ana/IRB approval letter.pdf" });
    fireEvent.drop(zone, { dataTransfer: { files: [file], types: ["Files"] } });
    expect((await within(card("Protocol record")).findAllByText("IRB approval letter.pdf")).length).toBe(2);
    expect(posted).toEqual({ paths: ["/Users/ana/IRB approval letter.pdf"] });
    expect(within(card("Protocol record")).getByText(/encrypted/)).toBeTruthy();
  });

  it("retention: lists what is due; Destroy raw data needs the typed confirmation, then shows the certificate", async () => {
    serve();
    let destroyed: any;
    server.use(
      http.get(url(`/projects/${PID}/retention`), () =>
        HttpResponse.json({ destroyAfter: "2026-01-01", due: [{ sourceId: "s1", title: "Interview with the harbour master", assetIds: ["a1", "a2"] }] }),
      ),
      http.post(url(`/projects/${PID}/retention/destroy`), async ({ request }) => {
        destroyed = await request.json();
        return HttpResponse.json({
          certificateFile: "Projects/Field/retention/destruction-2026-11-11 0930.json",
          certificate: { kind: "destruction-certificate", at: "2026-11-11T09:30:00.000Z", actor: "ana", assets: [{ assetId: "a1" }, { assetId: "a2" }], backups: { status: "none", containing: [], deleted: [] }, notice: "Each file was overwritten with zeros and then deleted." },
        });
      }),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const ret = card("Retention and destruction");
    expect(await within(ret).findByText("Interview with the harbour master")).toBeTruthy();
    const user = userEvent.setup();
    await user.click(within(ret).getByRole("button", { name: "Destroy raw data" }));
    const dialog = screen.getByRole("dialog", { name: "Destroy raw data" });
    const go = within(dialog).getByRole("button", { name: "Destroy permanently" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user.type(within(dialog).getByRole("textbox", { name: /Type destroy to confirm/ }), "destro");
    expect(go.disabled).toBe(true);
    await user.type(within(dialog).getByRole("textbox", { name: /Type destroy to confirm/ }), "y");
    expect(go.disabled).toBe(false);
    await user.click(go);
    expect(destroyed).toEqual({ assetIds: ["a1", "a2"], confirm: true });
    const cert = await screen.findByRole("region", { name: "Destruction certificate destruction-2026-11-11 0930.json" });
    expect(cert.textContent).toMatch(/2 files destroyed/);
    expect(cert.textContent).toMatch(/overwritten with zeros/);
    expect(cert.textContent).toMatch(/destruction-2026-11-11 0930\.json/);
  });

  /**
   * FR-655 (WB6 M3): what failed once and then worked leaves no sentence behind, so an old failure never stands beside a new
   * certificate. A sentence that is still true stays: a list that was read says nothing of a destruction that failed, and
   * a destruction that worked says nothing of a list that cannot be read.
   */
  describe("FR-655: the retention card's old errors", () => {
    const failed = (message: string) => HttpResponse.json({ error: { code: "INTERNAL", message } }, { status: 500 });
    /** The project's list and destruction, each failing once for every answer put in line, and working otherwise. */
    async function retention(o: { nextLists?: Array<Response | Promise<Response>>; nextPresses?: Response[] } = {}) {
      serve();
      const svc = { nextLists: o.nextLists ?? [], nextPresses: o.nextPresses ?? [], lists: 0, presses: 0, left: true };
      server.use(
        http.get(url(`/projects/${PID}/retention`), () => {
          svc.lists++;
          return svc.nextLists.shift() ?? HttpResponse.json({ destroyAfter: "2026-01-01", timeZone: null, due: svc.left ? [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }] : [] });
        }),
        http.post(url(`/projects/${PID}/retention/destroy`), () => {
          svc.presses++;
          const next = svc.nextPresses.shift();
          if (next) return next;
          svc.left = false;
          return HttpResponse.json({
            certificateFile: "Projects/Field/retention/destruction-2026-11-11 0930.json",
            certificate: { kind: "destruction-certificate", at: "2026-11-11T09:30:00.000Z", actor: "ana", assets: [{ assetId: "a1" }], backups: { status: "none", containing: [], deleted: [] }, notice: "Done." },
          });
        }),
        http.put(url(`/projects/${PID}/time-zone`), async ({ request }) => HttpResponse.json(await request.json())),
      );
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      await waitFor(() => expect(svc.lists).toBe(1));
      return svc;
    }
    const ret = () => within(card("Retention and destruction"));
    const errors = () => ret().queryAllByRole("alert").map((a) => a.textContent);
    async function press() {
      const user = userEvent.setup();
      await user.click(ret().getByRole("button", { name: "Destroy raw data" }));
      const dialog = within(screen.getByRole("dialog", { name: "Destroy raw data" }));
      await user.type(dialog.getByRole("textbox", { name: /Type destroy to confirm/ }), "destroy");
      await user.click(dialog.getByRole("button", { name: "Destroy permanently" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    const certificate = () => screen.findByRole("region", { name: "Destruction certificate destruction-2026-11-11 0930.json" });
    /** Another read of the list, as after "Save time zone". */
    async function readAgain(svc: { lists: number }) {
      const before = svc.lists;
      fireEvent.click(ret().getByRole("button", { name: "Save time zone" }));
      await waitFor(() => expect(svc.lists).toBe(before + 1));
    }

    it("the first try fails, the second works: its certificate is shown and the error is gone", async () => {
      await retention({ nextPresses: [failed("The files could not be overwritten.")] });
      await ret().findByText("Interview");
      await press();
      expect(errors()).toEqual(["The files could not be overwritten."]);
      await press();
      await certificate();
      await ret().findByText("Nothing is due for destruction.");
      expect(errors()).toEqual([]);
    });

    it("the second try fails too: its own sentence stands, alone", async () => {
      const svc = await retention({ nextPresses: [failed("The files could not be overwritten."), failed("The certificate could not be written.")] });
      await ret().findByText("Interview");
      await press();
      await press();
      expect(svc.presses).toBe(2);
      expect(errors()).toEqual(["The certificate could not be written."]);
    });

    it("a destruction failed and the list is read again: its sentence is still true, and stays", async () => {
      const svc = await retention({ nextPresses: [failed("The files could not be overwritten.")] });
      await ret().findByText("Interview");
      await press();
      svc.left = false;
      await readAgain(svc);
      await ret().findByText("Nothing is due for destruction.");
      expect(errors()).toEqual(["The files could not be overwritten."]);
    });

    it("what is due could not be listed, then it could: the error is gone", async () => {
      const svc = await retention();
      await ret().findByText("Interview");
      svc.nextLists.push(failed("What is due could not be read."));
      await readAgain(svc);
      await waitFor(() => expect(errors()).toEqual(["What is due could not be read."]));
      await readAgain(svc);
      await waitFor(() => expect(errors()).toEqual([]));
    });

    it("a destruction works and the list cannot be read after it: the list's sentence stands beside the certificate, and the old failure does not", async () => {
      const svc = await retention({ nextPresses: [failed("The files could not be overwritten.")] });
      await ret().findByText("Interview");
      await press();
      svc.nextLists.push(failed("What is due could not be read."));
      await press();
      await certificate();
      await waitFor(() => expect(errors()).toEqual(["What is due could not be read."]));
    });

    /** The interview is listed, and another read of the list is out: it is answered only by `release`. */
    async function heldRead() {
      const svc = await retention();
      await ret().findByText("Interview");
      let answer!: (r: Response) => void;
      svc.nextLists.push(new Promise<Response>((resolve) => { answer = resolve; }));
      await readAgain(svc);
      const release = async (r: Response) => {
        answer(r);
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      };
      return { svc, release };
    }

    it("the read after a destruction fails, and an older read answers last: the error is still true and stays, and the older list does not come back", async () => {
      const { svc, release } = await heldRead();
      svc.nextLists.push(failed("What is due could not be read."));
      await press();
      await certificate();
      await waitFor(() => expect(errors()).toEqual(["What is due could not be read."]));
      await release(HttpResponse.json({ destroyAfter: "2026-01-01", timeZone: null, due: [{ sourceId: "s1", title: "Interview as it was", assetIds: ["a1"] }] }));
      expect(errors()).toEqual(["What is due could not be read."]);
      expect(ret().queryByText("Interview as it was")).toBeNull();
    });

    it("the list is read after a destruction, and an older read fails last: no error stands beside the newer list", async () => {
      const { release } = await heldRead();
      await press();
      await certificate();
      await ret().findByText("Nothing is due for destruction.");
      await release(failed("What is due could not be read."));
      expect(errors()).toEqual([]);
      expect(ret().getByText("Nothing is due for destruction.")).toBeTruthy();
    });
  });

  // FR-751 (R641 B4, second round): the backups line is a sentence for each status, never the raw code.
  for (const [status, sentence] of [
    ["none", "Backups holding them: no listed backup held these files."],
    ["pending", "Backups holding them: at least one listed backup is still to be removed; the app will try again."],
    ["unknown-pending", "Backups holding them: at least one listed backup that may still hold them is still there."],
    ["deleted", "Backups holding them: none is left that holds them; the app removed each one that did."],
    ["no-longer-present", "Backups holding them: none is left. At least one listed backup is no longer there, and the app has no record of removing it."],
    ["something-new", "Backups holding them: the app cannot tell how they stand."],
  ] as const) {
    it(`the certificate's backups line for "${status}" is a sentence, not the code`, async () => {
      serve();
      server.use(
        http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: "2026-01-01", due: [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }] })),
        http.post(url(`/projects/${PID}/retention/destroy`), () =>
          HttpResponse.json({
            certificateFile: "Projects/Field/retention/destruction-2026-11-11 0930.json",
            certificate: { kind: "destruction-certificate", at: "2026-11-11T09:30:00.000Z", actor: "ana", assets: [{ assetId: "a1" }], backups: { status, containing: [], deleted: [] }, notice: "Done." },
          }),
        ),
      );
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      const ret = card("Retention and destruction");
      await within(ret).findByText("Interview");
      const user = userEvent.setup();
      await user.click(within(ret).getByRole("button", { name: "Destroy raw data" }));
      const dialog = screen.getByRole("dialog", { name: "Destroy raw data" });
      await user.type(within(dialog).getByRole("textbox", { name: /Type destroy to confirm/ }), "destroy");
      await user.click(within(dialog).getByRole("button", { name: "Destroy permanently" }));
      const cert = await screen.findByRole("region", { name: "Destruction certificate destruction-2026-11-11 0930.json" });
      expect(within(cert).getByText(sentence)).toBeTruthy();
      expect(cert.textContent).not.toContain(`Backups holding them: ${status}.`);
    });
  }

  // FR-770 (R704 3, 6): the certificate shown after a destruction says how its backups stood at the destruction and
  // each later change (its amendments) in the sentences of backupsStatusText, each with its date, in order.
  async function destroyAndShow(answer: Record<string, unknown>) {
    serve();
    server.use(
      http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: "2026-01-01", due: [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }] })),
      http.post(url(`/projects/${PID}/retention/destroy`), () => HttpResponse.json({ certificateFile: "Projects/Field/retention/destruction-2026-11-11 0930.json", ...answer })),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const ret = card("Retention and destruction");
    await within(ret).findByText("Interview");
    const user = userEvent.setup();
    await user.click(within(ret).getByRole("button", { name: "Destroy raw data" }));
    const dialog = screen.getByRole("dialog", { name: "Destroy raw data" });
    await user.type(within(dialog).getByRole("textbox", { name: /Type destroy to confirm/ }), "destroy");
    await user.click(within(dialog).getByRole("button", { name: "Destroy permanently" }));
    return screen.findByRole("region", { name: "Destruction certificate destruction-2026-11-11 0930.json" });
  }
  const certAt = (status: string, actor = "ana") => ({
    kind: "destruction-certificate",
    at: "2026-11-11T09:30:00.000Z",
    actor,
    assets: [{ assetId: "a1" }],
    backups: { status, containing: ["Backups/a.zip"], deleted: [] },
    notice: "Done.",
  });
  const amendment = (n: number, at: string, status: string) => ({
    file: `Projects/Field/retention/destruction-2026-11-11 0930.amendment-${n}.json`,
    sha256: "c".repeat(64),
    verified: true,
    content: { kind: "destruction-certificate-amendment", number: n, at, backups: { status } },
  });
  const linesOf = (cert: HTMLElement) =>
    within(within(cert).getByRole("list")).getAllByRole("listitem").map((li) => [li.querySelector("time")?.getAttribute("datetime"), li.querySelector("time")?.textContent, li.textContent]);

  it("FR-770: the backups at the destruction, then two amendments, in the order they happened, each a sentence with its date; no code shown", async () => {
    const said: unknown[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void said.push(a)));
    onTestFinished(() => spies.forEach((s) => s.mockRestore()));
    const cert = await destroyAndShow({
      // As presented by the service (its status brought up to date) and as written, with what was recorded beside it.
      certificate: certAt("deleted", "Dr. Nadia ‏حداد"),
      original: certAt("unknown-pending", "Dr. Nadia ‏حداد"),
      amendments: [amendment(1, "2026-11-11T09:30:02.000Z", "pending"), amendment(2, "2026-11-12T08:00:00.000Z", "deleted")],
      status: "deleted",
    });
    expect(linesOf(cert)).toEqual([
      ["2026-11-11T09:30:00.000Z", "2026-11-11T09:30:00.000Z UTC", "2026-11-11T09:30:00.000Z UTC — Backups holding them: at least one listed backup that may still hold them is still there."],
      ["2026-11-11T09:30:02.000Z", "2026-11-11T09:30:02.000Z UTC", "2026-11-11T09:30:02.000Z UTC — Backups holding them: at least one listed backup is still to be removed; the app will try again."],
      ["2026-11-12T08:00:00.000Z", "2026-11-12T08:00:00.000Z UTC", "2026-11-12T08:00:00.000Z UTC — Backups holding them: none is left that holds them; the app removed each one that did."],
    ]);
    // FR-807 (1): the first line, straight after the destruction, says UTC after its time too (the same reading as in the list).
    expect(cert.textContent).toContain("1 file destroyed on 2026-11-11T09:30:00.000Z UTC by ");
    for (const code of ["unknown-pending", "pending", "deleted"]) expect(cert.textContent).not.toMatch(new RegExp(`(^|[^-\\w])${code}([^-\\w]|$)`));
    // The researcher's name is outside text, shown with UserText; nothing of it is logged.
    expect(within(cert).getByText("Dr. Nadia ‏حداد").getAttribute("dir")).toBe("auto");
    expect(JSON.stringify(said)).not.toContain("Nadia");
  });

  for (const [status, sentence] of [
    ["none", "Backups holding them: no listed backup held these files."],
    ["pending", "Backups holding them: at least one listed backup is still to be removed; the app will try again."],
    ["unknown-pending", "Backups holding them: at least one listed backup that may still hold them is still there."],
    ["deleted", "Backups holding them: none is left that holds them; the app removed each one that did."],
    ["no-longer-present", "Backups holding them: none is left. At least one listed backup is no longer there, and the app has no record of removing it."],
  ] as const) {
    it(`FR-770: an amendment's "${status}" is said in its sentence with the amendment's date, after the line at the destruction`, async () => {
      const cert = await destroyAndShow({ certificate: certAt(status), original: certAt("pending"), amendments: [amendment(1, "2026-11-13T10:00:00.000Z", status)], status });
      const lines = linesOf(cert);
      expect(lines).toHaveLength(2);
      expect(lines[0]![2]).toBe("2026-11-11T09:30:00.000Z UTC — Backups holding them: at least one listed backup is still to be removed; the app will try again.");
      expect(lines[1]![2]).toBe(`2026-11-13T10:00:00.000Z UTC — ${sentence}`);
    });
  }

  it("FR-770 (R704 6): a code this version does not know (a newer build's) is shown as itself beside the existing sentence", async () => {
    const cert = await destroyAndShow({ certificate: certAt("pending"), original: certAt("pending"), amendments: [amendment(1, "2026-11-13T10:00:00.000Z", "kept-offsite")], status: "pending" });
    const lines = linesOf(cert);
    expect(lines[1]![2]).toBe("2026-11-13T10:00:00.000Z UTC — Backups holding them: the app cannot tell how they stand. (kept-offsite)");
    const code = within(cert).getByText("kept-offsite");
    expect(code.getAttribute("dir")).toBe("auto");
    expect(code.closest("code")).not.toBeNull();
  });

  it("the project's time zone (R93, R160): defaults explained, set once per click, refused in plain words tied to the field, cleared", async () => {
    serve();
    const sent: any[] = [];
    let release: (() => void) | undefined;
    let stored: string | null = null;
    server.use(
      http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: "2026-12-01", timeZone: stored, due: [] })),
      http.put(url(`/projects/${PID}/time-zone`), async ({ request }) => {
        const body = (await request.json()) as { timeZone: string | null };
        sent.push(body);
        if (body.timeZone === "Mars/Olympus") {
          return HttpResponse.json({ error: { code: "VALIDATION", message: "That is not a time zone name (for example Europe/Berlin or America/New_York)." } }, { status: 400 });
        }
        if (body.timeZone === "Asia/Tokyo") await new Promise<void>((r) => (release = r));
        stored = body.timeZone;
        return HttpResponse.json({ timeZone: stored });
      }),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const ret = card("Retention and destruction");
    const field = (await within(ret).findByRole("textbox", { name: "The project's time zone (protocol and retention dates)" })) as HTMLInputElement;
    expect(field.value).toBe("");
    // What applies when it is empty, and what a change does (R160 as amended, M5).
    expect(ret.textContent).toMatch(/Empty: protocol dates follow this computer's time zone, and the retention date is read in UTC/);
    expect(ret.textContent).toMatch(/Changing the time zone moves the moment the retention date takes effect, by up to a day/);
    expect(within(ret).getByRole("status").textContent).toMatch(/protocol dates in this computer's time zone, the retention date in UTC/);
    const user = userEvent.setup();
    const save = within(ret).getByRole("button", { name: "Save time zone" }) as HTMLButtonElement;

    await user.type(field, "Mars/Olympus");
    await user.click(save);
    const alert = await within(ret).findByRole("alert");
    expect(alert.textContent).toMatch(/not a time zone name/);
    // The error belongs to the field (M5).
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);

    await user.clear(field);
    await user.type(field, "Asia/Tokyo");
    expect(field.getAttribute("aria-invalid")).toBeNull();
    // Two clicks in the same tick (before React re-renders the button disabled) send one request (M9).
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(save.disabled).toBe(true));
    release?.();
    await waitFor(() => expect(within(ret).getByRole("status").textContent).toMatch(/Saved/));
    expect(sent.filter((b) => b.timeZone === "Asia/Tokyo")).toHaveLength(1);
    expect(field.value).toBe("Asia/Tokyo");

    expect(within(ret).getByRole("status").textContent).toMatch(/Saved\. The project's dates are read in Asia\/Tokyo/);

    await user.clear(field);
    await user.click(save);
    await waitFor(() => expect(sent.at(-1)).toEqual({ timeZone: null }));
    await waitFor(() => expect(within(ret).getByRole("status").textContent).toMatch(/retention date in UTC/));
  });

  it("drops a time-zone answer that arrives after the project changed (M9)", async () => {
    const OTHER = "0190f0f0-0000-7000-8000-000000000002";
    serve();
    let release: (() => void) | undefined;
    server.use(
      http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: null, timeZone: null, due: [] })),
      http.put(url(`/projects/${PID}/time-zone`), async () => {
        await new Promise<void>((r) => (release = r));
        return HttpResponse.json({ timeZone: "Asia/Tokyo" });
      }),
      http.get(url(`/projects/${OTHER}/governance`), () => HttpResponse.json({ yaml: YAML, sha256: SHA, violations: [] })),
      http.get(url(`/projects/${OTHER}/protocol/documents`), () => HttpResponse.json({ documents: [] })),
      http.get(url(`/projects/${OTHER}/retention`), () => HttpResponse.json({ destroyAfter: null, timeZone: "Europe/Oslo", due: [] })),
    );
    const api = makeApi();
    const { rerender } = render(<GovernanceSettings api={api} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const name = "The project's time zone (protocol and retention dates)";
    await user.type(await within(card("Retention and destruction")).findByRole("textbox", { name }), "Asia/Tokyo");
    await user.click(within(card("Retention and destruction")).getByRole("button", { name: "Save time zone" }));
    await waitFor(() => expect(release).toBeDefined());
    rerender(<GovernanceSettings api={api} projectId={OTHER} />);
    await waitFor(() => expect((within(card("Retention and destruction")).getByRole("textbox", { name }) as HTMLInputElement).value).toBe("Europe/Oslo"));
    release!();
    await new Promise((r) => setTimeout(r, 50));
    expect((within(card("Retention and destruction")).getByRole("textbox", { name }) as HTMLInputElement).value).toBe("Europe/Oslo");
    expect(within(card("Retention and destruction")).getByRole("status").textContent).not.toMatch(/Saved|Tokyo/);
  });
});

describe("capture methods (D11)", () => {
  const methods = () => within(card("Capture methods"));
  const box = (name: RegExp | string) => methods().getByRole("checkbox", { name }) as HTMLInputElement;
  const NOTE = /What a capture from the web also needs/;

  it("lists every capture method the rules know, in plain words, ticked as the rules say (a new project: the imports, not the web)", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const boxes = methods().getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes).toHaveLength(CAPTURE_METHODS.length);
    for (const m of CAPTURE_METHODS) expect(box(CAPTURE_LABEL[m]).checked, m).toBe((DEFAULTS.captureMethods as string[]).includes(m));
    expect(box(CAPTURE_LABEL.browser_capture).checked).toBe(false);
    expect(box(CAPTURE_LABEL.downloader).checked).toBe(false);
    expect(box(CAPTURE_LABEL.zotero_import).checked).toBe(true);
    // Plain words, not the rules file's names.
    expect(card("Capture methods").textContent).not.toMatch(/browser_capture|manual_upload|zotero_import/);
    expect(CAPTURE_LABEL.browser_capture).toMatch(/browser extension/);
    expect(CAPTURE_LABEL.downloader).toMatch(/Capture screen/);
  });

  it("allowing browser capture and the downloader is one governed change: a reason, then one PUT with the methods, the reason and the base version", async () => {
    const cap = serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(box(CAPTURE_LABEL.browser_capture));
    let dialog = screen.getByRole("dialog", { name: "Record a reason" });
    expect(dialog.textContent).toMatch(/loosens the project's rules/);
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Fieldwork on public pages");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    expect(box(CAPTURE_LABEL.browser_capture).checked).toBe(true);
    await user.click(box(CAPTURE_LABEL.downloader));
    dialog = screen.getByRole("dialog", { name: "Record a reason" });
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Videos of public hearings");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    expect(cap.puts).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Saved.")).toBeTruthy();
    expect(cap.puts).toHaveLength(1);
    const put = cap.puts[0]!;
    expect(put.body.baseSha256).toBe(SHA);
    expect(put.body.reason).toBe("Fieldwork on public pages (Dr Ana Souza); Videos of public hearings (Dr Ana Souza)");
    const saved = parse(put.body.yaml);
    expect(saved.captureMethods).toEqual(CAPTURE_METHODS.filter((m) => [...DEFAULTS.captureMethods, "browser_capture", "downloader"].includes(m)));
    // The rest of the file, comments included, is kept.
    expect(put.body.yaml).toMatch(/^# Rules reviewed by the IRB office/);
    expect(saved.protocol.number).toBe("IRB-2026-114");
  });

  it("turning a method off is stricter: no reason asked", async () => {
    const cap = serve({ yaml: "captureMethods: [manual_upload, browser_capture]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    expect(box(CAPTURE_LABEL.browser_capture).checked).toBe(true);
    await user.click(box(CAPTURE_LABEL.browser_capture));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(parse(cap.puts[0]!.body.yaml).captureMethods).toEqual(["manual_upload"]);
  });

  it("says, next to the web methods, what else a capture needs before it runs (R41): a legal basis, a protocol number", async () => {
    serve({ yaml: "protocol:\n  requireBeforeCapture: true\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const note = methods().getByRole("note", { name: NOTE });
    expect(note.textContent).toMatch(/legal basis/);
    expect(note.textContent).toMatch(/identifiable/);
    expect(note.textContent).toMatch(/protocol number/);
    for (const m of ["browser_capture", "downloader", "official_api"] as const) {
      expect(box(CAPTURE_LABEL[m]).getAttribute("aria-describedby")?.split(" ")).toContain(note.id);
    }
    expect(box(CAPTURE_LABEL.zotero_import).getAttribute("aria-describedby")).toBeNull();
  });

  it("with no identifiable data and no protocol required, the note says nothing else is needed", async () => {
    serve({ yaml: "identifiability:\n  containsIdentifiable: false\n  pseudonymizeFileNames: false\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const note = methods().getByRole("note", { name: NOTE });
    expect(note.textContent).toMatch(/Nothing else/);
    expect(note.textContent).not.toMatch(/legal basis/);
  });

  it("a default legal basis for social-media captures is set in the form (a governed loosening); the note then no longer asks for one", async () => {
    const cap = serve({ yaml: "captureMethods: [manual_upload, browser_capture]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const field = methods().getByRole("textbox", { name: /Default legal basis for social-media captures/ });
    await user.type(field, "Public task, GDPR Art. 6(1)(e)");
    expect(screen.queryByRole("dialog")).toBeNull(); // not one dialog per keystroke
    await user.tab();
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Approved by the DPO");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "R. Haddad");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    expect(methods().getByRole("note", { name: NOTE }).textContent).not.toMatch(/legal basis/);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(parse(cap.puts[0]!.body.yaml).consent.defaultLegalBasis).toEqual({ "social-media": "Public task, GDPR Art. 6(1)(e)" });
  });

  const pages = "Default legal basis for web pages (saved with the browser extension or from a pasted address; recorded with each page that gives none)";
  const posts = "Default legal basis for social-media captures (recorded with each capture that gives none)";
  const borrowing = "Web pages saved with the browser extension are recorded under the social-media basis above, because no basis for web pages is set. The extension says so with each page. Set a basis for web pages to stop this.";
  const basis = (name: string) => methods().getByRole("textbox", { name }) as HTMLInputElement;

  const pasted = "Pasted addresses: web pages the app opens and saves in its own browser";
  const needsPage = "Pasted addresses need a legal basis for web pages, because this project holds identifiable data. Set one above; the social-media basis is not used for them.";
  const copyNotice = "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";

  it.each([false, true])("describes the temporary copy in an encrypted project when Pasted addresses is checked: %s", async (enabled) => {
    serve({ yaml: `captureMethods: [${enabled ? "page_fetch" : "manual_upload"}]\nencryption: {atRest: optional}\n` });
    render(<GovernanceSettings api={makeApi()} projectId={PID} encrypted />);
    await loaded();
    const checkbox = box(pasted);
    const notice = methods().getByText(copyNotice);
    const description = (text: string) => text.includes(copyNotice);
    expect(checkbox.checked).toBe(enabled);
    expect(checkbox.closest("label")?.nextElementSibling).toBe(notice);
    expect(methods().getByRole("checkbox", { name: pasted, description })).toBe(checkbox);
    expect(methods().queryByRole("checkbox", { name: CAPTURE_LABEL.browser_capture, description })).toBeNull();
  });

  it.each([false, undefined])("omits the temporary copy notice when project encryption is %s even under a required encryption rule", async (encrypted) => {
    serve({ yaml: "captureMethods: [page_fetch]\nencryption: {atRest: required}\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} encrypted={encrypted} />);
    await loaded();
    expect(box(pasted).checked).toBe(true);
    expect(methods().queryByText(copyNotice)).toBeNull();
  });

  it("pasted addresses require separate opt-in and a reason even when extension capture already borrows the social basis", async () => {
    const cap = serve({ yaml: "captureMethods: [browser_capture]\nconsent: {defaultLegalBasis: {social-media: Public}}\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} encrypted={false} />);
    await loaded();
    const user = userEvent.setup();
    expect(box(pasted).checked).toBe(false);
    expect(methods().queryByText(needsPage)).toBeNull();
    await user.click(box(pasted));
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    expect(dialog.textContent).toContain(`Allowing “${pasted}” loosens the project's rules`);
    expect((within(dialog).getByRole("button", { name: "Record reason" }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Public articles");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Ana");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    expect(box(pasted).checked).toBe(true);
    expect(methods().getByText(borrowing)).toBeTruthy();
    const warning = methods().getByText(needsPage);
    expect(basis(pages).compareDocumentPosition(warning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(box(pasted).getAttribute("aria-describedby")?.split(" ")).toContain(warning.id);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(cap.puts[0]!.body.reason).toBe("Public articles (Ana)");
    expect(parse(cap.puts[0]!.body.yaml).captureMethods).toEqual(["browser_capture", "page_fetch"]);
  });

  it("shows the effective GDPR need without changing the saved checkbox or extension borrowing", async () => {
    serve({ yaml: `profiles: [gdpr]
captureMethods: [browser_capture, page_fetch]
consent: {requireLegalBasis: false, defaultLegalBasis: {social-media: Public}}
` });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect((screen.getByRole("checkbox", { name: /Every identifiable source records its legal basis/ }) as HTMLInputElement).checked).toBe(false);
    expect(methods().getByText(borrowing)).toBeTruthy();
    expect(methods().getByText(needsPage)).toBeTruthy();
  });

  it("pasted addresses use the web default alone and never show extension borrowing on their own", async () => {
    serve({ yaml: "captureMethods: [page_fetch]\nconsent: {defaultLegalBasis: {social-media: Public, web-page: Articles}}\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(box(pasted).checked).toBe(true);
    expect(methods().queryByText(needsPage)).toBeNull();
    const user = userEvent.setup();
    await user.clear(basis(pages));
    await user.tab();
    expect(methods().getByText(needsPage)).toBeTruthy();
    expect(methods().queryByText(borrowing)).toBeNull();
    await user.click(box(pasted));
    expect(methods().queryByText(needsPage)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["identifiability: {containsIdentifiable: false}", "consent: {requireLegalBasis: false}"])("pasted addresses need no default with %s", async (rule) => {
    serve({ yaml: `captureMethods: [page_fetch]\n${rule}\n` });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(box(pasted).checked).toBe(true);
    expect(methods().queryByText(needsPage)).toBeNull();
  });

  it("edits the two defaults with separate reasons, reloads both and clears only the page basis", async () => {
    const cap = serve({ yaml: `captureMethods: [browser_capture]
consent:
  defaultLegalBasis:
    social-media: Original
    reference-lookup: Research
` });
    const view = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(methods().getByText(borrowing)).toBeTruthy();
    expect(basis(pages).value).toBe("");
    expect(basis(posts).value).toBe("Original");
    const user = userEvent.setup();
    const change = async (name: string, value: string, description: string, reason: string) => {
      const field = basis(name);
      await user.clear(field);
      await user.type(field, value);
      await user.tab();
      const dialog = screen.getByRole("dialog", { name: "Record a reason" });
      expect(dialog.textContent).toContain(description);
      expect(within(dialog).getByText(value).getAttribute("dir")).toBe("auto");
      await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), reason);
      await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Ana");
      await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    };
    await change(posts, "Social", "Setting the default legal basis for social-media captures to “Social”", "Public posts");
    expect(methods().getByText(borrowing)).toBeTruthy();
    await change(pages, "مهمة عامة", "Setting the default legal basis for web pages to “مهمة عامة”", "Articles");
    expect(methods().queryByText(borrowing)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    const { yaml, reason } = cap.puts[0]!.body;
    expect(reason).toBe("Public posts (Ana); Articles (Ana)");
    expect(parse(yaml).consent.defaultLegalBasis).toEqual({ "social-media": "Social", "web-page": "مهمة عامة", "reference-lookup": "Research" });
    view.unmount();
    const reloaded = serve({ yaml });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(basis(posts).value).toBe("Social");
    expect(basis(pages).value).toBe("مهمة عامة");
    expect(methods().queryByText(borrowing)).toBeNull();
    await user.clear(basis(pages));
    await user.tab();
    expect(methods().getByText(borrowing)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(parse(reloaded.puts[0]!.body.yaml).consent.defaultLegalBasis).toEqual({ "social-media": "Social", "reference-lookup": "Research" });
  });

  describe("R1094 (CI #524, FR-910): a basis field edited at once after `loaded()` keeps the edit, whatever the machine's speed", () => {
    // On a busy runner the 0 ms timer that ends a wait can come due before React runs the effects it queued with the render
    // that drew the cards; the field's own effect (its draft taking the rules' value) then ran inside the next edit and
    // undid it. Here every 0 ms timer comes due at once, so that order no longer depends on the machine.
    const zeroMsTimersDueAtOnce = () => {
      const real = globalThis.setTimeout;
      const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
        ms ? real(fn, ms, ...args) : (queueMicrotask(() => fn(...args)), 0)) as typeof setTimeout);
      onTestFinished(() => spy.mockRestore());
    };

    it("the cleared page basis stays empty and the warning shows (CI #524)", async () => {
      zeroMsTimersDueAtOnce();
      serve({ yaml: "captureMethods: [page_fetch]\nconsent: {defaultLegalBasis: {social-media: Public, web-page: Articles}}\n" });
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      const user = userEvent.setup();
      await user.clear(basis(pages));
      await user.tab();
      expect(basis(pages).value).toBe("");
      expect(methods().getByText(needsPage)).toBeTruthy();
    });

    it("the social-media basis typed over holds only what is typed (FR-910)", async () => {
      zeroMsTimersDueAtOnce();
      serve({ yaml: "captureMethods: [browser_capture]\nconsent: {defaultLegalBasis: {social-media: Original}}\n" });
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      const user = userEvent.setup();
      await user.clear(basis(posts));
      await user.type(basis(posts), "Social");
      expect(basis(posts).value).toBe("Social");
    });
  });

  it.each(["\u200b", "\ud800"])("an invisible or malformed page basis %# does not stop borrowing or prompt for a loosening", async (value) => {
    serve({ yaml: "captureMethods: [browser_capture]\nconsent: {defaultLegalBasis: {social-media: Public, web-page: " + JSON.stringify(value) + "}}\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(methods().getByText(borrowing)).toBeTruthy();
    const user = userEvent.setup();
    await user.type(basis(pages), "\u2800");
    await user.tab();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(methods().getByText(borrowing)).toBeTruthy();
    await user.click(box(CAPTURE_LABEL.browser_capture));
    expect(methods().queryByText(borrowing)).toBeNull();
  });

  it("a locked or read-only project shows the methods but cannot change them, and says why", async () => {
    const cap = serve({ yaml: "captureMethods: [manual_upload, browser_capture]\n" });
    const why = "This project is locked, so its rules cannot be changed until it is unlocked.";
    render(<GovernanceSettings api={makeApi()} projectId={PID} readOnlyReason={why} />);
    await loaded();
    expect(box(CAPTURE_LABEL.browser_capture).checked).toBe(true);
    for (const b of methods().getAllByRole("checkbox") as HTMLInputElement[]) expect(b.disabled).toBe(true);
    const bases = methods().getAllByRole("textbox", { name: /Default legal basis/ }) as HTMLInputElement[];
    expect(bases).toHaveLength(3);
    for (const basis of bases) expect(basis.disabled).toBe(true);
    const reason = screen.getByText(why);
    const group = methods().getByRole("group", { name: /from the web/ });
    expect(group.getAttribute("aria-describedby")?.split(" ")).toContain(reason.id);
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    // The other controls are read-only too.
    expect((within(card("Encryption")).getByRole("combobox", { name: "Encryption at rest" }) as HTMLSelectElement).disabled).toBe(true);
    expect(cap.puts).toHaveLength(0);
  });
});

describe("the default legal basis for files a person adds themselves (FR-845)", () => {
  const LABEL = "Default legal basis for files you add yourself";
  const HINT = "For example: Public task, GDPR Art. 6(1)(e). Setting or changing it loosens the rules, so it asks for a reason.";
  const READABLE = "In an encrypted project this text can be read without the passphrase. Do not put a person's name in it.";
  /** A rules file with `lines` under the default legal bases, between two that belong to other sources. */
  const rules = (lines = "") => `# Rules reviewed by the ethics office
captureMethods: [ manual_upload ] # only our own files
consent:
  # Agreed with the data protection officer
  defaultLegalBasis:
    social-media: Public # posts
${lines}    reference-lookup: Research
protocol:
  number: P-1 # first approval
`;
  const group = () => within(within(card("Capture methods")).getByRole("group", { name: "How sources may come in from files and other programs" }));
  const field = () => group().getByRole<HTMLInputElement>("textbox", { name: LABEL });
  const dialogs = () => screen.queryAllByRole("dialog").length;
  const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" });
  const raw = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "governance.yaml" });

  async function open(yaml?: string, props: Partial<GovernanceSettingsProps> = {}) {
    const cap = serve(yaml === undefined ? {} : { yaml });
    render(<GovernanceSettings api={makeApi()} projectId={PID} {...props} />);
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
    return cap;
  }
  /** Types `text` in place of what the field holds, and leaves it. */
  function enter(text: string) {
    fireEvent.change(field(), { target: { value: text } });
    fireEvent.blur(field());
  }
  /** The one dialog open asks about `text`; records a reason in it. */
  function record(text: string) {
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    expect(dialog.textContent).toContain(`Setting consent.defaultLegalBasis.manual-upload to ${JSON.stringify(text)} loosens the project's rules, so it needs a reason.`);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), { target: { value: "Our own files" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Approved by" }), { target: { value: "Ana" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Record reason" }));
    expect(dialogs()).toBe(0);
  }
  const saved = async () => {
    fireEvent.click(save());
    await screen.findByText("Saved.");
  };

  it.each([undefined, false, true])("stands under the boxes for files and other programs, empty in a usual project; its hint is read out with it, and what can be read without the passphrase (encrypted: %s)", async (encrypted) => {
    await open(undefined, { encrypted });
    expect([field().value, field().disabled, field().maxLength, field().dir]).toEqual(["", false, 2000, "auto"]);
    expect(group().getAllByRole("checkbox").at(-1)!.compareDocumentPosition(field()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(group().getByRole("textbox", { name: LABEL, description: encrypted ? `${HINT} ${READABLE}` : HINT })).toBe(field());
    expect(screen.queryAllByText(READABLE)).toHaveLength(encrypted ? 1 : 0);
  });

  it.each(["{Tab}", "{Enter}"])("typed and left with %s, it asks for a reason once; “Save changes” then sends the new line, with every other line as it was", async (key) => {
    const cap = await open(rules());
    const user = userEvent.setup();
    await user.type(field(), "Public task");
    expect(dialogs()).toBe(0);
    await user.keyboard(key);
    expect(dialogs()).toBe(1);
    expect(screen.getByText('"Public task"').getAttribute("dir")).toBe("auto");
    record("Public task");
    expect(field().value).toBe("Public task");
    expect(cap.puts).toEqual([]);
    await saved();
    expect(cap.puts.map((p) => p.body)).toEqual([{ yaml: rules().replace("Research\n", "Research\n    manual-upload: Public task\n"), baseSha256: SHA, reason: "Our own files (Ana)" }]);
  });

  it("a changed text asks for a reason, and the comments at its line stay; cancelling brings the saved text back and leaves nothing to save", async () => {
    const yaml = rules("    # Our own files\n    manual-upload: Consent form # since May\n");
    const cap = await open(yaml);
    expect(field().value).toBe("Consent form");
    enter("Public task");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect([field().value, dialogs(), raw().value, save().disabled]).toEqual(["Consent form", 0, yaml, true]);
    enter("Public task");
    record("Public task");
    await saved();
    expect(cap.puts.map((p) => p.body.yaml)).toEqual([yaml.replace("Consent form", "Public task")]);
  });

  it.each([
    ["its own name", "    manual-upload: Consent form # since May\n"],
    ["the old name", "    manual_upload: Consent form # since May\n"],
    ["both names", "    manual_upload: Old form\n    manual-upload: Consent form\n"],
  ])("emptied, it takes the line out without a reason, and every other line stays (%s)", async (_, lines) => {
    const cap = await open(rules(lines));
    expect(field().value).toBe("Consent form");
    enter("");
    expect([field().value, dialogs(), raw().value]).toEqual(["", 0, rules()]);
    await saved();
    expect(cap.puts.map((p) => p.body)).toEqual([{ yaml: rules(), baseSha256: SHA }]);
  });

  it.each([
    ["the old name", "    # Our own files\n    manual_upload: Consent form # since May\n"],
    ["both names", "    manual_upload: Old form\n    # Our own files\n    manual-upload: Consent form # since May\n"],
  ])("a text under %s is the one shown; a change sends the new name alone, so no note about the old one is left", async (_, lines) => {
    const cap = await open(rules(lines));
    expect(field().value).toBe("Consent form");
    enter("Public task");
    record("Public task");
    await saved();
    const { yaml } = cap.puts[0]!.body;
    expect(yaml).toBe(rules("    # Our own files\n    manual-upload: Public task # since May\n"));
    expect(parseGovernanceWithWarnings(yaml).notes).toEqual([]);
  });

  it("the saved text typed again after a change asks for no reason, under the old name too", async () => {
    await open(rules("    manual_upload: Consent form\n"));
    enter("Public task");
    record("Public task");
    enter("Consent form");
    expect([field().value, dialogs(), raw().value]).toEqual(["Consent form", 0, rules("    manual-upload: Consent form\n")]);
  });

  it.each(["   ", "\u200b", "\u2800 \u00ad", "\ud800"])("a text that shows nothing or is malformed (%j) counts as empty: nothing is asked and nothing is left to save", async (text) => {
    const yaml = "consent: {defaultLegalBasis: {social-media:   Public}}\n";
    await open(yaml);
    enter(text);
    expect([dialogs(), raw().value, save().disabled]).toEqual([0, yaml, true]);
  });

  it.each([
    'Public task: Art. 6(1)(e), "own" files # agreed in May',
    "%# - {manual_upload: [Old",
    "\u0645\u0647\u0645\u0629 \u0639\u0627\u0645\u0629: \u0627\u0644\u0645\u0627\u062f\u0629 6",
    `${"Public task: Art. 6 # ".repeat(90)}and nothing else.`,
  ])("a text %# that looks like something else to YAML is asked about, saved and shown as typed", async (text) => {
    const cap = await open(rules("    manual_upload: Consent form # since May\n"));
    enter(text);
    record(text);
    expect(field().value).toBe(text);
    await saved();
    expect(field().value).toBe(text);
    const { config, warnings } = parseGovernanceWithWarnings(cap.puts[0]!.body.yaml);
    expect(config.consent.defaultLegalBasis).toEqual({ "social-media": "Public", "manual-upload": text, "reference-lookup": "Research" });
    expect(warnings).toEqual([]);
  });

  it.each(["manual-upload", "manual_upload"])("a text under %s that another line of the file points to can be emptied or changed: the screen stays, and so does the other line's text", async (key) => {
    const file = (own: string) => `consent:\n  defaultLegalBasis:\n${own}    web-page: Consent form\n`;
    const yaml = `consent:\n  defaultLegalBasis:\n    ${key}: &b Consent form\n    web-page: *b\n`;
    await open(yaml);
    expect(field().value).toBe("Consent form");
    enter("Public task");
    record("Public task");
    expect([field().value, raw().value]).toEqual(["Public task", file("    manual-upload: Public task\n")]);
    fireEvent.change(raw(), { target: { value: yaml } });
    await waitFor(() => expect(field().value).toBe("Consent form"));
    enter("");
    expect(screen.getByRole("heading", { name: "Governance" })).toBeTruthy();
    expect([field().value, dialogs(), raw().value]).toEqual(["", 0, file("")]);
  });

  it("a value that is not a text shows as none, and a text typed takes its place", async () => {
    await open("consent:\n  defaultLegalBasis:\n    manual-upload: 6\n");
    expect(field().value).toBe("");
    enter("Public task");
    record("Public task");
    expect([field().value, raw().value]).toEqual(["Public task", "consent:\n  defaultLegalBasis:\n    manual-upload: Public task\n"]);
  });

  it.each(["This project is locked, so its rules cannot be changed until it is unlocked.", "This library is open read-only here, so its rules cannot be changed."])("is off, showing the saved text, with the reason of the screen: %s", async (readOnlyReason) => {
    await open(rules("    manual_upload: Consent form\n"), { readOnlyReason });
    expect([field().disabled, field().value]).toEqual([true, "Consent form"]);
    expect(group().getByRole("textbox", { name: LABEL, description: HINT })).toBe(field());
    expect(field().closest("fieldset")!.getAttribute("aria-describedby")).toBe(screen.getByText(readOnlyReason).id);
  });

  it("is off while the rules cannot be read, and on again with their text once they can", async () => {
    await open("consent: {defaultLegalBasis: {manual_upload: Consent form}\n");
    expect(screen.getByRole("alert").textContent).toContain("governance.yaml cannot be read");
    expect([field().disabled, field().value]).toEqual([true, ""]);
    fireEvent.change(raw(), { target: { value: "consent: {defaultLegalBasis: {manual_upload: Consent form}}\n" } });
    await waitFor(() => expect([field().disabled, field().value]).toEqual([false, "Consent form"]));
  });
});

describe("a locked project or a read-only library: nothing on the screen offers a change (Task 64 review M1)", () => {
  const REASONS = ["This project is locked, so its rules cannot be changed until it is unlocked.", "This library is open read-only here, so its rules cannot be changed."];
  it.each(REASONS)("“%s”: approval documents, time zone and destruction are off, the reason is shown once, and no request is sent", async (why) => {
    const sent: string[] = [];
    serve();
    server.use(
      http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: "2026-01-01", timeZone: "Europe/Oslo", due: [{ sourceId: "s1", title: "Interview", assetIds: ["a1"] }] })),
      http.post(url(`/projects/${PID}/protocol/documents`), () => {
        sent.push("documents");
        return HttpResponse.json({ results: [], documents: [] });
      }),
      http.put(url(`/projects/${PID}/time-zone`), () => {
        sent.push("time-zone");
        return HttpResponse.json({ timeZone: null });
      }),
      http.post(url(`/projects/${PID}/retention/destroy`), () => {
        sent.push("destroy");
        return HttpResponse.json({});
      }),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} readOnlyReason={why} />);
    await loaded();
    expect(screen.getAllByText(why)).toHaveLength(1);
    const reasonId = screen.getByText(why).id;
    const protocol = card("Protocol record");
    expect((within(protocol).getByRole("textbox", { name: "Or add a document by its full path" }) as HTMLInputElement).disabled).toBe(true);
    expect((within(protocol).getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    const ret = card("Retention and destruction");
    const tz = (await within(ret).findByRole("textbox", { name: /time zone/ })) as HTMLInputElement;
    expect(tz.value).toBe("Europe/Oslo");
    expect(tz.disabled).toBe(true);
    const saveZone = within(ret).getByRole("button", { name: "Save time zone" }) as HTMLButtonElement;
    expect(saveZone.disabled).toBe(true);
    expect(saveZone.getAttribute("aria-describedby")?.split(" ")).toContain(reasonId);
    // What is due is still listed, but cannot be destroyed.
    expect(within(ret).getByText("Interview")).toBeTruthy();
    const destroy = within(ret).getByRole("button", { name: "Destroy raw data" }) as HTMLButtonElement;
    expect(destroy.disabled).toBe(true);
    expect(destroy.getAttribute("aria-describedby")?.split(" ")).toContain(reasonId);
    fireEvent.click(saveZone);
    fireEvent.click(destroy);
    expect(screen.queryByRole("dialog")).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual([]);
  });
});

describe("Save changes: one request per action (Task 64 review M10)", () => {
  /** A stricter change (no reason asked), and a PUT that waits until released; later PUTs answer 409. */
  async function ready() {
    let release!: () => void;
    const cap: Captured = { puts: [] };
    serve();
    server.use(
      http.put(url(`/projects/${PID}/governance`), async ({ request }) => {
        cap.puts.push({ body: await request.json(), ifMatch: null });
        if (cap.puts.length > 1) return HttpResponse.json({ error: { code: "CONFLICT", message: "changed" } }, { status: 409 });
        await new Promise<void>((r) => (release = r));
        return HttpResponse.json({ violations: [], loosened: [], sha256: "b".repeat(64) });
      }),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(within(card("Protocol record")).getByRole("checkbox", { name: "A protocol record is required before capture" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    return { cap, user, release: () => release(), save: screen.getByRole("button", { name: "Save changes" }) };
  }

  it("two clicks send one PUT, and Saved. stays", async () => {
    const { cap, save, release } = await ready();
    // Both clicks before React renders again (as a fast double click can land).
    act(() => {
      save.click();
      save.click();
    });
    await waitFor(() => expect(cap.puts).toHaveLength(1));
    release();
    expect(await screen.findByText("Saved.")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(cap.puts).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Enter held on the focused button sends one PUT", async () => {
    const { cap, save, user, release } = await ready();
    save.focus();
    // Key repeats can land before the button is re-rendered as busy: two in one go, then held.
    act(() => {
      save.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      save.click();
      save.click();
    });
    await user.keyboard("{Enter>5/}");
    await waitFor(() => expect(cap.puts).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(cap.puts).toHaveLength(1);
    release();
    expect(await screen.findByText("Saved.")).toBeTruthy();
  });
});

describe("capture methods, smaller points (Task 64 review)", () => {
  it("a default legal basis whose reason is cancelled goes back to the saved value (M2)", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.type(within(card("Capture methods")).getByRole("textbox", { name: /Default legal basis for social-media captures/ }), "Public task");
    await user.tab();
    await user.click(within(screen.getByRole("dialog", { name: "Record a reason" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect((within(card("Capture methods")).getByRole("textbox", { name: /Default legal basis for social-media captures/ }) as HTMLInputElement).value).toBe(""));
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  });

  // R468 (I2, by its reason): the legal-basis fields go back WITHOUT a remount, so focus stays on the same element.
  it("a cancelled reason puts the web legal basis back, and focus on the same field (R468)", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const field = within(card("Capture methods")).getByRole("textbox", { name: /Default legal basis for social-media captures/ }) as HTMLInputElement;
    await user.type(field, "Public task{Enter}");
    await user.click(within(screen.getByRole("dialog", { name: "Record a reason" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(field.value).toBe(""));
    expect(within(card("Capture methods")).getByRole("textbox", { name: /Default legal basis for social-media captures/ })).toBe(field);
    expect(document.activeElement).toBe(field);
  });

  it("a cancelled reason puts the typed-references legal basis back, and focus on the same field (R468)", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const find = () => within(card("How Find and acquire may get works")).getByRole("textbox", { name: /Default legal basis for records made from typed references/ }) as HTMLInputElement;
    const field = find();
    await user.type(field, "Legitimate interest{Enter}");
    await user.click(within(screen.getByRole("dialog", { name: "Record a reason" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(field.value).toBe(""));
    expect(find()).toBe(field);
    expect(document.activeElement).toBe(field);
  });

  it("a comma-separated list whose reason is cancelled goes back to the saved value (FR-390)", async () => {
    serve({ yaml: "protocol:\n  platforms: [youtube]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const field = () => within(card("Protocol record")).getByRole("textbox", { name: "Platforms" }) as HTMLInputElement;
    expect(field().value).toBe("youtube");
    await user.type(field(), ", vimeo");
    await user.tab();
    await user.click(within(screen.getByRole("dialog", { name: "Record a reason" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(field().value).toBe("youtube"));
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  });

  // R468 (I2): the draft goes back WITHOUT the field being remounted, so focus comes back to the
  // same element the dialog was opened from (Enter) or that Tab had moved to (the next field).
  it("a cancelled reason puts the list back and focus on the same field it was opened from, by Enter (FR-390, R468)", async () => {
    serve({ yaml: "protocol:\n  platforms: [youtube]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const field = within(card("Protocol record")).getByRole("textbox", { name: "Platforms" }) as HTMLInputElement;
    await user.type(field, ", vimeo{Enter}");
    await user.click(within(screen.getByRole("dialog", { name: "Record a reason" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(field.value).toBe("youtube"));
    expect(within(card("Protocol record")).getByRole("textbox", { name: "Platforms" })).toBe(field);
    expect(document.activeElement).toBe(field);
  });

  it("a cancelled reason puts the list back and focus on the field Tab had moved to (FR-390, R468)", async () => {
    serve({ yaml: "protocol:\n  platforms: [youtube]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const field = within(card("Protocol record")).getByRole("textbox", { name: "Platforms" }) as HTMLInputElement;
    const next = within(card("Protocol record")).getByRole("textbox", { name: "Populations" });
    await user.type(field, ", vimeo");
    await user.tab();
    await user.click(within(screen.getByRole("dialog", { name: "Record a reason" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(field.value).toBe("youtube"));
    expect(within(card("Protocol record")).getByRole("textbox", { name: "Platforms" })).toBe(field);
    expect(document.activeElement).toBe(next);
  });

  it("the reason dialog shows the typed legal basis as the person's own text, with its own direction (M7)", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.type(within(card("Capture methods")).getByRole("textbox", { name: /Default legal basis for social-media captures/ }), "مهمة عامة");
    await user.tab();
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    expect(within(dialog).getByText("مهمة عامة").getAttribute("dir")).toBe("auto");
  });

  it("the note names the protocol's platform scope when it has one (M6)", async () => {
    serve({ yaml: "identifiability:\n  containsIdentifiable: false\n  pseudonymizeFileNames: false\nprotocol:\n  platforms: [youtube]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const note = within(card("Capture methods")).getByRole("note", { name: /What a capture from the web also needs/ });
    expect(note.textContent).toMatch(/platforms the protocol approves/);
    expect(note.textContent).not.toMatch(/Nothing else/);
  });
});

describe("How Find and acquire may get works (Find and acquire Task F13; R301, R302 b; plan Amendment A3)", () => {
  const FIND = "How Find and acquire may get works";
  const ELICIT = "Elicit (a commercial service; it receives the words you type and nothing about this project)";
  const findCard = () => within(card(FIND));
  const way = (label: string) => findCard().getByRole("checkbox", { name: label }) as HTMLInputElement;
  const lookups = () => within(card("Processing location")).getByRole("textbox", { name: "Metadata lookups" }) as HTMLInputElement;
  const reason = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), text);
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
  };

  it("the three ways, ticked by default, and the one line R301 fixed for good", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    for (const m of ["reference_lookup", "free_copy", "library_access"] as const) expect(way(ACQUIRE_LABEL[m]).checked, m).toBe(true);
    expect(card(FIND).textContent).toContain("A file found for a record is never added without your confirmation.");
    expect(way(ELICIT).checked).toBe(false);
    expect(card(FIND).textContent).not.toMatch(/free_copy|reference_lookup|library_access/);
  });

  it("unticking free copies writes acquireMethods without free_copy, with no reason asked", async () => {
    const cap = serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(way(ACQUIRE_LABEL.free_copy));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(way(ACQUIRE_LABEL.free_copy).checked).toBe(false);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    const saved = parse(cap.puts[0]!.body.yaml);
    expect(saved.acquireMethods).toEqual(["reference_lookup", "library_access"]);
    expect(cap.puts[0]!.body.reason).toBeUndefined();
    expect(cap.puts[0]!.body.yaml).toMatch(/^# Rules reviewed by the IRB office/);
  });

  it("ticking it asks for a reason, as the other loosenings do, and the PUT carries it", async () => {
    const cap = serve({ yaml: "acquireMethods: [reference_lookup, library_access]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    expect(way(ACQUIRE_LABEL.free_copy).checked).toBe(false);
    await user.click(way(ACQUIRE_LABEL.free_copy));
    expect(screen.getByRole("dialog", { name: "Record a reason" }).textContent).toMatch(/loosens the project's rules/);
    await reason(user, "Open-access copies are fine here");
    expect(way(ACQUIRE_LABEL.free_copy).checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(parse(cap.puts[0]!.body.yaml).acquireMethods).toEqual(["reference_lookup", "free_copy", "library_access"]);
    expect(cap.puts[0]!.body.reason).toBe("Open-access copies are fine here (Dr Ana Souza)");
  });

  it("the Elicit box and the vendors field agree both ways; ticking asks for a reason and declares the vendor", async () => {
    const cap = serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    // Tick the box: the field shows it.
    await user.click(way(ELICIT));
    await reason(user, "Elicit is in the protocol");
    expect(way(ELICIT).checked).toBe(true);
    expect(lookups().value).toBe("crossref, openalex, openlibrary, loc, elicit");
    // Edit the field: the box follows.
    await user.clear(lookups());
    await user.type(lookups(), "crossref, openalex");
    await user.tab();
    expect(way(ELICIT).checked).toBe(false);
    await user.clear(lookups());
    await user.type(lookups(), "crossref, elicit");
    await user.tab();
    // Through the field it is the same loosening, with the same reason asked.
    await reason(user, "Elicit is in the protocol");
    expect(way(ELICIT).checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    const saved = parse(cap.puts[0]!.body.yaml);
    expect(saved.processing.metadata_lookup).toEqual(["crossref", "elicit"]);
    expect(saved.vendors).toEqual([{ id: "elicit" }]);
  });

  it("unticking Elicit removes it from metadata lookups and nothing else; the vendors stay byte for byte; no reason asked", async () => {
    const vendors = "vendors:\n  - id: deepl # translation, DPA signed 2026-03\n    dpa: true\n  - id: elicit\n    dpa: true\n";
    const yaml = `${YAML}processing:\n  metadata_lookup: [crossref, elicit, openalex]\n  translation: [deepl]\n${vendors}`;
    const cap = serve({ yaml });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    expect(way(ELICIT).checked).toBe(true);
    await user.click(way(ELICIT));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(lookups().value).toBe("crossref, openalex");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    const text: string = cap.puts[0]!.body.yaml;
    expect(parse(text).processing).toEqual({ metadata_lookup: ["crossref", "openalex"], translation: ["deepl"] });
    expect(text).toContain(vendors);
  });

  it("ticking or unticking Elicit saves a whole number beyond 2^53 elsewhere in the file as it stands there (FR-1187)", async () => {
    const exception = "exceptions:\n  - control: audit.enabled\n    value: 9007199254740993 # counted by hand\n    reason: Approved\n    by: Ana\n    at: 2026-11-01T00:00:00Z\n";
    for (const lookups of ["", "processing:\n  metadata_lookup: [crossref, elicit]\n"]) {
      const cap = serve({ yaml: `${YAML}${lookups}${exception}` });
      const view = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      const user = userEvent.setup();
      expect(way(ELICIT).checked).toBe(lookups !== "");
      await user.click(way(ELICIT));
      if (!lookups) await reason(user, "Elicit is in the protocol");
      expect(way(ELICIT).checked).toBe(lookups === "");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await screen.findByText("Saved.");
      const text: string = cap.puts[0]!.body.yaml;
      expect(parse(text).processing.metadata_lookup.includes("elicit")).toBe(lookups === "");
      expect(text).toContain(exception);
      view.unmount();
    }
  });

  it("ticking Elicit where a vendor of that name is already declared keeps its declaration as it is", async () => {
    const vendors = "vendors:\n  - id: elicit # DPA signed\n    dpa: true\n";
    const cap = serve({ yaml: `${YAML}${vendors}` });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(way(ELICIT));
    await reason(user, "Approved");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    const text: string = cap.puts[0]!.body.yaml;
    expect(text).toContain(vendors);
    expect(parse(text).vendors).toEqual([{ id: "elicit", dpa: true }]);
    expect(parse(text).processing.metadata_lookup).toEqual(["crossref", "openalex", "openlibrary", "loc", "elicit"]);
  });

  it("the reference-lookup legal basis is there: set in the form (a governed loosening) and written under its category", async () => {
    const cap = serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    const field = findCard().getByRole("textbox", { name: /Default legal basis for records made from typed references/ });
    const hint = document.getElementById(field.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toMatch(/For records made from references you type into Find and acquire/);
    await user.type(field, "Legitimate interest, GDPR Art. 6(1)(f)");
    await user.tab();
    await reason(user, "Bibliographic records only");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(parse(cap.puts[0]!.body.yaml).consent.defaultLegalBasis).toEqual({ "reference-lookup": "Legitimate interest, GDPR Art. 6(1)(f)" });
  });

  it("a locked project shows the boxes but cannot change them", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} readOnlyReason="This project is locked, so its rules cannot be changed until it is unlocked." />);
    await loaded();
    for (const b of findCard().getAllByRole("checkbox") as HTMLInputElement[]) expect(b.disabled).toBe(true);
    expect((findCard().getByRole("textbox", { name: /Default legal basis/ }) as HTMLInputElement).disabled).toBe(true);
  });
});

describe("The Elicit box says what the rules in force say (R314 a, e, f)", () => {
  const FIND = "How Find and acquire may get works";
  const ELICIT = "Elicit (a commercial service; it receives the words you type and nothing about this project)";
  const findCard = () => within(card(FIND));
  const elicitBox = () => findCard().getByRole("checkbox", { name: ELICIT }) as HTMLInputElement;
  const described = (el: HTMLElement) =>
    (el.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" | ");
  const DEFAULT_LOOKUPS = ["crossref", "openalex", "openlibrary", "loc"];
  /** The service's own violation for a vendor dropped by a profile (core merge.ts), as GET /governance gives it. */
  const dropped = (profile: "gdpr" | "hipaa") => ({ control: "processing.metadata_lookup", required: DEFAULT_LOOKUPS, actual: [...DEFAULT_LOOKUPS, "elicit"], profile });
  const file = (profile: string, agreement: string) =>
    `profiles: [${profile}]\nprocessing:\n  metadata_lookup: [crossref, openalex, openlibrary, loc, elicit]\nvendors:\n  - id: elicit\n${agreement}`;
  const NOT_ALLOWED = /Named, but NOT allowed:/;
  const ALLOWED = "Allowed by this project's rules.";

  it("GDPR, Elicit named without dpa: ticked, Named, but NOT allowed, with the reason, tied to the box; the violation is on this card too", async () => {
    serve({ yaml: file("gdpr", ""), violations: [dropped("gdpr")] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(elicitBox().checked).toBe(true);
    const said = described(elicitBox());
    expect(said).toMatch(NOT_ALLOWED);
    expect(said).toContain("Named, but NOT allowed: under GDPR, a data processing agreement must be recorded for Elicit under vendors (dpa: true).");
    expect(said).not.toContain(ALLOWED);
    expect(card(FIND).textContent).toMatch(/processing\.metadata_lookup: GDPR requires/);
  });

  it("GDPR with dpa: true: Allowed by this project's rules.", async () => {
    serve({ yaml: file("gdpr", "    dpa: true\n"), violations: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(described(elicitBox())).toContain(ALLOWED);
    expect(described(elicitBox())).not.toMatch(NOT_ALLOWED);
  });

  it("HIPAA without baa: not allowed, with its reason; with baa: true: allowed", async () => {
    serve({ yaml: file("hipaa", ""), violations: [dropped("hipaa")] });
    const view = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(described(elicitBox())).toContain("Named, but NOT allowed: under HIPAA, a business associate agreement must be recorded for Elicit under vendors (baa: true).");
    view.unmount();
    serve({ yaml: file("hipaa", "    baa: true\n"), violations: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(described(elicitBox())).toContain(ALLOWED);
  });

  it("no profile: allowed; unticked: neither sentence", async () => {
    serve({ yaml: file("", ""), violations: [] });
    const view = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(described(elicitBox())).toContain(ALLOWED);
    view.unmount();
    serve({ violations: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(elicitBox().checked).toBe(false);
    expect(card(FIND).textContent).not.toContain(ALLOWED);
    expect(card(FIND).textContent).not.toMatch(NOT_ALLOWED);
  });

  it("R314 e: ticking then unticking in one draft removes the vendor entry the draft added; one the saved file had stays byte for byte", async () => {
    const cap = serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(elicitBox());
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Trying");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    await user.click(elicitBox());
    await user.click(within(card("Protocol record")).getByRole("checkbox", { name: "A protocol record is required before capture" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    const saved = parse(cap.puts[0]!.body.yaml);
    expect(saved.vendors).toBeUndefined();
    expect(saved.processing.metadata_lookup).not.toContain("elicit");
  });

  it("R316 a: a violation with no profile, or one the screen has no words for, says only that the rules in force do not allow it; the GDPR and HIPAA reasons are as built", async () => {
    const bare = { control: "processing.metadata_lookup", required: DEFAULT_LOOKUPS, actual: [...DEFAULT_LOOKUPS, "elicit"] };
    serve({ yaml: file("", ""), violations: [bare] });
    const view = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(described(elicitBox())).toContain("Named, but NOT allowed by the rules in force.");
    expect(described(elicitBox())).not.toMatch(/undefined|profile/);
    expect(described(elicitBox())).not.toContain(ALLOWED);
    view.unmount();
    serve({ yaml: file("", ""), violations: [{ ...bare, profile: "ferpa" }] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(described(elicitBox())).toContain("Named, but NOT allowed by the rules in force.");
    expect(described(elicitBox())).not.toMatch(/ferpa|profile does not allow/);
  });

  it("R316 b: ticked while the project may not look references up: says Elicit is not asked, tied to the box; with looking up allowed: Allowed", async () => {
    const NOT_ASKED = "Named, but Find and acquire may not look references up in this project, so Elicit is not asked.";
    serve({ yaml: `acquireMethods: [free_copy, library_access]\nprocessing:\n  metadata_lookup: [crossref, elicit]\nvendors:\n  - id: elicit\n`, violations: [] });
    const view = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(elicitBox().checked).toBe(true);
    expect(described(elicitBox())).toContain(NOT_ASKED);
    expect(described(elicitBox())).not.toContain(ALLOWED);
    view.unmount();
    serve({ yaml: `acquireMethods: [reference_lookup]\nprocessing:\n  metadata_lookup: [crossref, elicit]\nvendors:\n  - id: elicit\n`, violations: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(described(elicitBox())).toContain(ALLOWED);
    expect(described(elicitBox())).not.toContain(NOT_ASKED);
  });

  it("R316 b: a violation still comes first when lookups are not allowed either", async () => {
    serve({ yaml: `profiles: [gdpr]\nacquireMethods: [free_copy]\nprocessing:\n  metadata_lookup: [crossref, openalex, openlibrary, loc, elicit]\nvendors:\n  - id: elicit\n`, violations: [dropped("gdpr")] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(described(elicitBox())).toContain("Named, but NOT allowed: under GDPR");
    expect(described(elicitBox())).not.toContain(ALLOWED);
  });

  it("R316 b: ticked but not yet saved, the sentence says it will be said once the changes are saved", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(elicitBox());
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Trying");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    expect(elicitBox().checked).toBe(true);
    expect(described(elicitBox())).toContain("What this project's rules allow for Elicit is said here once the changes are saved.");
    expect(described(elicitBox())).not.toContain(ALLOWED);
  });

  it("R316 c: an entry the researcher typed for Elicit in the same draft (an agreement, a comment) stays when the box is unticked; nothing typed: nothing left of the box's entry", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(elicitBox());
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Trying");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    await user.click(screen.getByRole("button", { name: "View governance.yaml" }));
    const raw = screen.getByRole("textbox", { name: "governance.yaml" }) as HTMLTextAreaElement;
    expect(raw.value).toContain("- id: elicit\n");
    fireEvent.change(raw, { target: { value: raw.value.replace("- id: elicit\n", "- id: elicit # DPA signed 2026-10\n    dpa: true\n") } });
    await user.click(elicitBox());
    expect(elicitBox().checked).toBe(false);
    const text = (screen.getByRole("textbox", { name: "governance.yaml" }) as HTMLTextAreaElement).value;
    expect(text).toContain("vendors:");
    expect(text).toContain("- id: elicit # DPA signed 2026-10\n    dpa: true\n");
    expect(parse(text).vendors).toEqual([{ id: "elicit", dpa: true }]);
    expect(parse(text).processing.metadata_lookup).not.toContain("elicit");
  });

  it("R316 c: a comment alone on the box's entry also keeps it", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(elicitBox());
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Trying");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    await user.click(screen.getByRole("button", { name: "View governance.yaml" }));
    const raw = screen.getByRole("textbox", { name: "governance.yaml" }) as HTMLTextAreaElement;
    fireEvent.change(raw, { target: { value: raw.value.replace("- id: elicit\n", "- id: elicit # to be agreed\n") } });
    await user.click(elicitBox());
    const text = (screen.getByRole("textbox", { name: "governance.yaml" }) as HTMLTextAreaElement).value;
    expect(text).toContain("# to be agreed");
    expect(parse(text).vendors).toEqual([{ id: "elicit" }]);
  });

  it("R314 f: ways the rules file names that this version does not know are kept as written when a box is ticked or unticked", async () => {
    const cap = serve({ yaml: "acquireMethods: [reference_lookup, a_later_way]\n" });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const user = userEvent.setup();
    await user.click(findCard().getByRole("checkbox", { name: ACQUIRE_LABEL.reference_lookup }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(findCard().getByRole("checkbox", { name: ACQUIRE_LABEL.library_access }));
    const dialog = screen.getByRole("dialog", { name: "Record a reason" });
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Library access agreed");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Dr Ana Souza");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(parse(cap.puts[0]!.body.yaml).acquireMethods).toEqual(["library_access", "a_later_way"]);
  });
});

describe("rules the engine cannot read are said (R379 FR-A18, R58)", () => {
  const PROBE = "encryption: {atRest: optional}\nresidencey: {allowed: [local]}\n";
  const FIXED = "encryption: {atRest: optional}\nresidency: {allowed: [device]}\n";
  const ALERT = "The app cannot read this project's rules. Until they are corrected it refuses every capture, import, change and export in this project.";

  function serveRead(get: Record<string, unknown>, put?: Record<string, unknown>) {
    const puts: any[] = [];
    server.use(
      http.get(url(`/projects/${PID}/governance`), () => HttpResponse.json({ sha256: SHA, violations: [], ...get })),
      http.put(url(`/projects/${PID}/governance`), async ({ request }) => {
        puts.push(await request.json());
        return HttpResponse.json({ violations: [], loosened: [], sha256: "b".repeat(64), readable: true, issues: [], warnings: [], ...put });
      }),
      http.get(url(`/projects/${PID}/protocol/documents`), () => HttpResponse.json({ documents: [] })),
      http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: null, due: [] })),
    );
    return puts;
  }

  it("readable false: the alert and the issues; the cards still render; a corrected text saves and the alert goes; focus is not moved", async () => {
    const puts = serveRead({ yaml: PROBE, readable: false, issues: ["residencey: unknown key (check spelling) in governance.yaml"], warnings: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const alert = screen.getAllByRole("alert").find((a) => a.textContent?.includes(ALERT))!;
    expect(alert).toBeTruthy();
    expect(alert.className).toContain("ao-warning");
    expect(within(alert).getByRole("listitem").textContent).toBe("residencey: unknown key (check spelling) in governance.yaml");
    expect(document.activeElement).toBe(document.body);
    // The cards still show what the file says, so it can be corrected.
    expect((within(card("Encryption")).getByRole("combobox", { name: "Encryption at rest" }) as HTMLSelectElement).value).toBe("optional");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "View governance.yaml" }));
    fireEvent.change(screen.getByRole("textbox", { name: "governance.yaml" }), { target: { value: FIXED } });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(puts[0].yaml).toBe(FIXED);
    expect(screen.queryByText(ALERT)).toBeNull();
    expect(screen.queryByText(/residencey: unknown key/)).toBeNull();
  });

  it("readable with warnings: a note (not an alert) and the list; gone after a save that has none", async () => {
    const w = 'consent.defaultLegalBasis.manual_upload: ignored, "manual-upload" is set (the old spelling of the same category)';
    serveRead({ yaml: YAML, readable: true, issues: [], warnings: [w] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const lead = screen.getByText("The rules were read, with these notes:");
    const note = lead.closest("div")!;
    expect(note.getAttribute("role")).not.toBe("alert");
    expect(within(note).getByRole("listitem").textContent).toBe(w);
    expect(screen.queryByText(ALERT)).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "View governance.yaml" }));
    fireEvent.change(screen.getByRole("textbox", { name: "governance.yaml" }), { target: { value: `${YAML}audit:\n  enabled: true\n` } });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(screen.queryByText("The rules were read, with these notes:")).toBeNull();
  });

  it("FR-672 (R745 1): both unmet: said once, in the alert's place, the encryption line first; no line sends the person to a change below (the app refuses it); focus is not moved", async () => {
    serveRead({ yaml: "", readable: true, issues: [], warnings: [], unmet: ["pseudonymize-names", "encryption"] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const lead = screen.getByText(GOVERNANCE_UNMET_TEXT);
    const note = lead.closest("[role=alert]") as HTMLElement;
    expect(note).toBeTruthy();
    expect(note.className).toContain("ao-warning");
    expect(screen.getAllByText(GOVERNANCE_UNMET_TEXT)).toHaveLength(1);
    const lines = within(note).getAllByRole("listitem").map((li) => li.textContent);
    expect(lines).toEqual([GOVERNANCE_UNMET_LINES.encryption, GOVERNANCE_UNMET_PSEUDONYM_WITH_ENCRYPTION_LINE]);
    // The reasons are the refusals' own words; nothing says "change … below".
    expect(lines[0]!.startsWith(`${GOVERNANCE_NEEDS_ENCRYPTION_REASON}. `)).toBe(true);
    expect(lines[1]!.startsWith(`${GOVERNANCE_NEEDS_PSEUDONYM_MAP_REASON}. `)).toBe(true);
    for (const l of lines) expect(l).not.toMatch(/change “.*” below/u);
    expect(screen.queryByText(ALERT)).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("FR-672 (R745 1): only pseudonymised names unmet: its line advises the change below; a save that makes the change (which the service accepts) makes the note go", async () => {
    const puts = serveRead({ yaml: "encryption: {atRest: optional}\n", readable: true, issues: [], warnings: [], unmet: ["pseudonymize-names"] }, { unmet: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const note = screen.getByText(GOVERNANCE_UNMET_TEXT).closest("[role=alert]") as HTMLElement;
    expect(within(note).getAllByRole("listitem").map((li) => li.textContent)).toEqual([GOVERNANCE_UNMET_LINES["pseudonymize-names"]]);
    expect(GOVERNANCE_UNMET_LINES["pseudonymize-names"]).toContain("change “Pseudonymise file and folder names” below");
    expect(document.activeElement).toBe(document.body);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "View governance.yaml" }));
    fireEvent.change(screen.getByRole("textbox", { name: "governance.yaml" }), { target: { value: "encryption: {atRest: optional}\nidentifiability: {pseudonymizeFileNames: false}\n" } });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Saved.");
    expect(puts).toHaveLength(1);
    expect(screen.queryByText(GOVERNANCE_UNMET_TEXT)).toBeNull();
  });

  it("FR-672: rules that are read and met, or an older service's answer without the field: no such note", async () => {
    for (const get of [{ unmet: [] }, {}]) {
      serveRead({ yaml: YAML, readable: true, issues: [], warnings: [], ...get });
      const { unmount } = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      expect(screen.queryByText(GOVERNANCE_UNMET_TEXT)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      unmount();
    }
  });

  it("R397 a: a missing file: the alert with its issue; a save asks for a reason and an approver, then puts the rules back", async () => {
    const MISSING = "The rules file (governance.yaml) is missing from this project's folder.";
    const puts: any[] = [];
    server.use(
      http.get(url(`/projects/${PID}/governance`), () => HttpResponse.json({ yaml: "", sha256: SHA, violations: [], readable: false, issues: [MISSING], warnings: [] })),
      http.put(url(`/projects/${PID}/governance`), async ({ request }) => {
        const b = (await request.json()) as { reason?: string };
        puts.push(b);
        if (!b.reason) return HttpResponse.json({ error: { code: "VALIDATION", message: "The project's rules file is missing, so putting rules back needs a reason: audit.enabled is looser than the strictest rules" } }, { status: 400 });
        return HttpResponse.json({ violations: [], loosened: [], sha256: "b".repeat(64), readable: true, issues: [], warnings: [] });
      }),
      http.get(url(`/projects/${PID}/protocol/documents`), () => HttpResponse.json({ documents: [] })),
      http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: null, due: [] })),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const alert = screen.getAllByRole("alert").find((a) => a.textContent?.includes(ALERT))!;
    expect(within(alert).getByRole("listitem").textContent).toBe(MISSING);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "View governance.yaml" }));
    fireEvent.change(screen.getByRole("textbox", { name: "governance.yaml" }), { target: { value: FIXED } });
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = await screen.findByRole("dialog", { name: "Record a reason" });
    expect(dialog.textContent).toMatch(/is missing, so putting rules back needs a reason/);
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Putting the rules back");
    await user.type(within(dialog).getByRole("textbox", { name: "Approved by" }), "Ana");
    await user.click(within(dialog).getByRole("button", { name: "Record reason" }));
    await screen.findByText("Saved.");
    expect(puts).toHaveLength(2);
    expect(puts[1].reason).toBe("Putting the rules back (Ana)");
    expect(puts[1].yaml).toBe(FIXED);
    expect(screen.queryByText(ALERT)).toBeNull();
  });

  it("R397 d: an issue quoting markup is shown as text, never as markup", async () => {
    const issue = "<img src=x onerror=alert(1)>: unknown key (check spelling) in governance.yaml";
    serveRead({ yaml: PROBE, readable: false, issues: [issue], warnings: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    const alert = screen.getAllByRole("alert").find((a) => a.textContent?.includes(ALERT))!;
    expect(within(alert).getByRole("listitem").textContent).toBe(issue);
    expect(document.querySelector("img")).toBeNull();
  });

  describe("FR-636: lines of the rules file the app does not use, said in plain sentences", () => {
    const OLD = "consent.defaultLegalBasis.manual_upload";
    const W = ['consent.defaultLegalBasis.manual_upload: the category is now spelled "manual-upload"; the old key is read as it, please rename it', 'exceptions.0.control: "residencey.allowed" is not a known control path; it waives nothing', "a note from a newer service"];
    const NOTES = [
      { code: "legal-basis-old-name", key: OLD },
      { code: "exception-unknown-control", key: "exceptions.0.control" },
      { code: "a-later-code", key: "<b>later</b>.key" },
    ];

    it("each known note in its own sentence, one the screen does not know with its key as text; once, below the unmet note, not an alert; the raw lines are not shown", async () => {
      serveRead({ yaml: YAML, readable: true, issues: [], warnings: W, notes: NOTES, unmet: ["pseudonymize-names"] });
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      const lead = screen.getByText("The rules were read, with these notes:");
      const note = lead.closest("div")!;
      expect(note.getAttribute("role")).not.toBe("alert");
      expect(within(note).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        GOVERNANCE_NOTE_LINES["legal-basis-old-name"],
        `${GOVERNANCE_NOTE_LINES["exception-unknown-control"]} exceptions.0.control.`,
        `${GOVERNANCE_NOTE_UNKNOWN_TEXT} <b>later</b>.key.`,
      ]);
      // R770: word for word; true with a profile selected too (core's merge.test pins what the engine does).
      expect(within(note).getAllByRole("listitem")[1]!.textContent).toBe(
        "An exception in this project's rules file names a rule the app does not know. The app does not use it: it waives nothing, and every rule applies as if the exception were not there. The exception is at: exceptions.0.control.",
      );
      expect(document.querySelector("b")).toBeNull();
      expect(screen.getAllByText("The rules were read, with these notes:")).toHaveLength(1);
      for (const w of W) expect(screen.queryByText(w)).toBeNull();
      // Below the unmet note.
      const unmet = screen.getByText(GOVERNANCE_UNMET_TEXT).closest("[role=alert]")!;
      expect(unmet.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("more than twenty: twenty sentences, then \"and N more.\"", async () => {
      const many = Array.from({ length: 23 }, (_, i) => ({ code: "exception-unknown-control", key: `exceptions.${i}.control` }));
      serveRead({ yaml: YAML, readable: true, issues: [], warnings: [], notes: many });
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      const items = within(screen.getByText("The rules were read, with these notes:").closest("div")!).getAllByRole("listitem");
      expect(items).toHaveLength(21);
      expect(items[20]!.textContent).toBe("and 3 more.");
    });

    it("R770: a service that sends twenty and says how many more: twenty sentences, then \"and N more.\" with the whole count", async () => {
      const sent = Array.from({ length: 20 }, (_, i) => ({ code: "exception-unknown-control", key: `exceptions.${i}.control` }));
      serveRead({ yaml: YAML, readable: true, issues: [], warnings: [], notes: sent, notesMore: 5 });
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      const items = within(screen.getByText("The rules were read, with these notes:").closest("div")!).getAllByRole("listitem");
      expect(items).toHaveLength(21);
      expect(items[20]!.textContent).toBe(andMoreText(5));
    });

    it("R770: a malformed or newer element of the notes shows nothing and takes nothing down; a good note beside it is said", async () => {
      serveRead({ yaml: YAML, readable: true, issues: [], warnings: W, notes: [null, {}, { code: "x" }, { code: "legal-basis-old-name", key: 5 }, NOTES[0]] });
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      const items = within(screen.getByText("The rules were read, with these notes:").closest("div")!).getAllByRole("listitem");
      expect(items.map((li) => li.textContent)).toEqual([GOVERNANCE_NOTE_LINES["legal-basis-old-name"]]);
      expect(document.body.textContent).not.toContain("undefined");
      expect(screen.getByRole("heading", { name: "Governance" })).toBeTruthy();
    });

    it("rules with no notes show nothing; a locked project shows nothing of them", async () => {
      serveRead({ yaml: YAML, readable: true, issues: [], warnings: [], notes: [] });
      const { unmount } = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      expect(screen.queryByText("The rules were read, with these notes:")).toBeNull();
      unmount();
      serveRead({ yaml: YAML, readable: true, issues: [], warnings: W, notes: NOTES });
      render(<GovernanceSettings api={makeApi()} projectId={PID} projectLocked readOnlyReason="This project is locked." />);
      await loaded();
      expect(screen.queryByText("The rules were read, with these notes:")).toBeNull();
      expect(screen.queryByText(GOVERNANCE_NOTE_LINES["legal-basis-old-name"])).toBeNull();
      for (const w of W) expect(screen.queryByText(w)).toBeNull();
    });
  });

  it("readable without warnings: nothing new is shown", async () => {
    serveRead({ yaml: YAML, readable: true, issues: [], warnings: [] });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    expect(screen.queryByText(ALERT)).toBeNull();
    expect(screen.queryByText("The rules were read, with these notes:")).toBeNull();
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });
});

describe("Automatic transcription, on the Governance screen (whole channels, Task 9)", () => {
  const LABEL = "Transcribe captured audio and video automatically";
  const background = () => backgroundApi(createClient(BASE, TOKEN));

  it('the Governance screen shows "Transcribe captured audio and video automatically" and saves it once', async () => {
    serve();
    const m = mockBackground({ noEvents: true, holdSwitches: true }, BASE);
    server.use(...m.handlers);
    render(<GovernanceSettings api={makeApi()} projectId={PID} background={background()} />);
    const section = await screen.findByRole("region", { name: "Automatic transcription" });
    const box = (await within(section).findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(false);
    expect(
      within(section).getByText(
        "Applies to captures from links, channels, playlists and profiles. Files you import or drop in are not transcribed by this switch; “Transcribe everything without a transcript” in the sources list covers them.",
      ),
    ).toBeTruthy();
    await userEvent.click(box);
    await waitFor(() => expect(m.count(`PUT /projects/${PID}/automation`)).toBe(1));
    // Disabled while saving: a second press sends nothing.
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(true);
    await userEvent.click(box);
    m.release();
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(true);
    expect(m.bodies(`PUT /projects/${PID}/automation`)).toEqual([{ transcribeNewMedia: true }]);
    // The governance rules themselves are not saved by the switch.
    expect(screen.getByRole("button", { name: "Save changes" }).hasAttribute("disabled")).toBe(true);
  });

  it("a failed save puts the switch back and says so", async () => {
    serve();
    const m = mockBackground(
      {
        noEvents: true,
        automation: { [PID]: { transcribeNewMedia: true } },
        automationAnswer: () => HttpResponse.json({ error: { code: "READ_ONLY", message: "This library is read-only." } }, { status: 409 }),
      },
      BASE,
    );
    server.use(...m.handlers);
    render(<GovernanceSettings api={makeApi()} projectId={PID} background={background()} />);
    const box = (await screen.findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(true));
    await userEvent.click(box);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("This library is read-only, so nothing was changed.");
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    expect(m.count(`PUT /projects/${PID}/automation`)).toBe(1);
  });

  it("FR-774: the project's switch offers no reset of a settings file, even for a refusal that names one (it reads the project's record)", async () => {
    serve();
    const m = mockBackground(
      {
        noEvents: true,
        automationAnswer: () =>
          HttpResponse.json({ error: { code: "UNAVAILABLE", message: "The setting for keeping this Mac awake could not be read, so it was not changed.", reason: "background" } }, { status: 503 }),
      },
      BASE,
    );
    server.use(...m.handlers);
    render(<GovernanceSettings api={makeApi()} projectId={PID} background={background()} />);
    const section = await screen.findByRole("region", { name: "Automatic transcription" });
    const box = (await within(section).findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    await userEvent.click(box);
    await within(section).findByRole("alert");
    expect(m.count(`PUT /projects/${PID}/automation`)).toBe(1);
    expect(screen.queryByRole("button", { name: /^Reset/ })).toBeNull();
    expect(screen.queryByText(/reset it\./)).toBeNull();
  });

  it("FR-779: the project's switch refused by a 503 in the service's own words shows that sentence alone, the whole alert", async () => {
    serve();
    const m = mockBackground(
      {
        noEvents: true,
        automationAnswer: () =>
          HttpResponse.json({ error: { code: "UNAVAILABLE", message: "The setting for keeping this Mac awake could not be read, so it was not changed.", reason: "background" } }, { status: 503 }),
      },
      BASE,
    );
    server.use(...m.handlers);
    render(<GovernanceSettings api={makeApi()} projectId={PID} background={background()} />);
    const section = await screen.findByRole("region", { name: "Automatic transcription" });
    const box = (await within(section).findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    await userEvent.click(box);
    expect((await within(section).findByRole("alert")).textContent).toBe("The setting for keeping this Mac awake could not be read, so it was not changed.");
  });

  it("the project's switch is off on a read-only library, with the screen's reason", async () => {
    serve();
    const m = mockBackground({ noEvents: true }, BASE);
    server.use(...m.handlers);
    const why = "This library is read-only, so its rules cannot be changed here.";
    render(<GovernanceSettings api={makeApi()} projectId={PID} background={background()} readOnlyReason={why} />);
    const box = (await screen.findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(m.count(`GET /projects/${PID}/automation`)).toBe(1));
    expect(box.disabled).toBe(true);
    const described = (box.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "");
    expect(described).toContain(why);
    await userEvent.click(box);
    expect(m.count(`PUT /projects/${PID}/automation`)).toBe(0);
  });

  it("a failed first read of the project's switch says so, with Try again; pressed, it reads again and the switch is shown (R684)", async () => {
    serve();
    const m = mockBackground(
      { noEvents: true, extra: [http.get(`${BASE}/projects/:id/automation`, () => HttpResponse.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 }), { once: true })] },
      BASE,
    );
    server.use(...m.handlers);
    render(<GovernanceSettings api={makeApi()} projectId={PID} background={background()} />);
    const section = await screen.findByRole("region", { name: "Automatic transcription" });
    const alert = await within(section).findByRole("alert");
    expect(alert.textContent).toBe("This setting could not be read.Try again");
    const box = within(section).getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(within(section).queryByRole("alert")).toBeNull();
    expect(m.count(`GET /projects/${PID}/automation`)).toBe(1);
    expect(document.activeElement).toBe(within(section).getByRole("heading", { level: 2, name: "Automatic transcription" }));
  });

  it("a first read of the project's switch that never answers is given up at the screen's first-read limit, with Try again (R684)", async () => {
    serve();
    const m = mockBackground({ noEvents: true, holdReads: true }, BASE);
    server.use(...m.handlers);
    render(<GovernanceSettings api={makeApi()} projectId={PID} background={background()} firstReadMs={300} />);
    const section = await screen.findByRole("region", { name: "Automatic transcription" });
    const alert = await within(section).findByRole("alert", {}, { timeout: 5000 });
    expect(alert.textContent).toBe("This setting could not be read.Try again");
    m.release();
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    const box = within(section).getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(m.count(`GET /projects/${PID}/automation`)).toBe(2);
  });

  it("two changes of the project's switch in the same moment send one request (R684)", async () => {
    serve();
    const m = mockBackground({ noEvents: true }, BASE);
    server.use(...m.handlers);
    render(<GovernanceSettings api={makeApi()} projectId={PID} background={background()} />);
    const box = (await screen.findByRole("checkbox", { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    act(() => {
      fireEvent.click(box);
      fireEvent.click(box);
    });
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(m.bodies(`PUT /projects/${PID}/automation`)).toEqual([{ transcribeNewMedia: true }]);
    expect(box.checked).toBe(true);
  });

  it("on a locked project the section is not shown and nothing is read for it; unlocked, it appears with the read value (R686)", async () => {
    serve();
    // The service refuses a locked project's switch (423), as it refuses the project's other routes.
    server.use(...lockedAutomation());
    const m = mockBackground({ noEvents: true, automation: { [PID]: { transcribeNewMedia: true } }, locked: [PID] }, BASE);
    server.use(...m.handlers);
    const why = "This project is locked, so its rules cannot be changed until it is unlocked.";
    const api = makeApi();
    const bg = background();
    const view = render(<GovernanceSettings api={api} projectId={PID} background={bg} readOnlyReason={why} projectLocked />);
    // The screen's other sections have been read and shown: the switch has had every chance to read.
    await screen.findByText("Nothing is due for destruction.");
    expect(screen.queryByRole("heading", { name: "Automatic transcription" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: LABEL })).toBeNull();
    expect(m.count(`GET /projects/${PID}/automation`)).toBe(0);
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    // Unlocked: the section appears and reads the project's value.
    server.use(...mockBackground({ noEvents: true, automation: { [PID]: { transcribeNewMedia: true } } }, BASE).handlers);
    view.rerender(<GovernanceSettings api={api} projectId={PID} background={bg} />);
    const section = await screen.findByRole("region", { name: "Automatic transcription" });
    const box = within(section).getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(true);
  });
});

describe("FR-710, FR-808: the protocol's dates on the capture card", () => {
  // The capture card's list of what a capture also needs reads "today" in the zone the policy engine reads the
  // protocol's dates in (R160, `dateRuleZone`): the project's time zone when one is set, else the computer's. A project
  // set to Pacific/Auckland, opened in Chicago at 20:00 on 3 December (15:00 on 4 December in Auckland), with a protocol
  // that expired on 3 December: every capture is refused, and the card says so.
  const EXPIRED = (d: string) => `A renewed protocol approval: it expired on ${d}, and captures are refused until it is renewed.`;
  for (const c of [
    { what: "a Chicago computer at 20:00 on 3 December: not yet expired", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: null, expires: "2026-12-03", expired: false },
    { what: "an Auckland computer at 08:00 on 4 December: expired", at: "2026-12-03T19:00:00.000Z", tz: "Pacific/Auckland", zone: null, expires: "2026-12-03", expired: true },
    { what: "reads today in the project's time zone when one is set (Chicago computer, Auckland project)", at: "2026-12-04T02:00:00.000Z", tz: "America/Chicago", zone: "Pacific/Auckland", expires: "2026-12-03", expired: true },
    { what: "a Chicago computer at the spring change (01:59:57 on 14 March): expired the day before", at: "2027-03-14T07:59:57.000Z", tz: "America/Chicago", zone: null, expires: "2027-03-13", expired: true },
  ]) {
    it(c.what, async () => {
      const zone = process.env.TZ;
      process.env.TZ = c.tz;
      vi.setSystemTime(new Date(c.at));
      onTestFinished(() => {
        vi.useRealTimers();
        if (zone === undefined) delete process.env.TZ;
        else process.env.TZ = zone;
      });
      // Review I1: the zone comes with the rules (an answer without the field, a stand-in, counts as none set).
      serveZoned(c.expires, c.zone);
      server.use(http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: null, timeZone: c.zone, due: [] })));
      render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      await loaded();
      if (c.zone) await screen.findByDisplayValue(c.zone);
      else await screen.findByText("Nothing is due for destruction.");
      if (c.expired) await waitFor(() => expect(card("Capture methods").textContent).toContain(EXPIRED(c.expires)));
      else expect(card("Capture methods").textContent).not.toContain("it expired on");
    });
  }

  /** The rules, with the project's zone in the same answer (`zone` null: the field is left out, as a stand-in does). */
  function serveZoned(expires: string, zone: string | null) {
    serve({ yaml: `protocol:\n  number: IRB-2026-114\n  expires: "${expires}"\n` });
    server.use(http.get(url(`/projects/${PID}/governance`), () => HttpResponse.json({ yaml: `protocol:\n  number: IRB-2026-114\n  expires: "${expires}"\n`, sha256: SHA, violations: [], ...(zone ? { timeZone: zone } : {}) })));
  }
  function chicagoAt(at: string) {
    const zone = process.env.TZ;
    process.env.TZ = "America/Chicago";
    vi.setSystemTime(new Date(at));
    onTestFinished(() => {
      vi.useRealTimers();
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    });
  }

  // Review I1: the Retention part's read is not the card's source. A Chicago computer at 20:00 on 3 December, the project
  // set to Pacific/Auckland (4 December there), a protocol that expired on 3 December: the engine refuses every capture.
  for (const c of [
    {
      what: "never answers",
      handler: () =>
        new Promise<Response>((resolve) => {
          // Held back for the whole test, released when it ends.
          onTestFinished(() => resolve(HttpResponse.json({ destroyAfter: null, timeZone: "Pacific/Auckland", due: [] })));
        }),
    },
    { what: "answers 500", handler: () => HttpResponse.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 }) },
  ]) {
    it(`I1: the card reads the zone that came with the rules when the Retention part's read ${c.what}`, async () => {
      chicagoAt("2026-12-04T02:00:00.000Z");
      serveZoned("2026-12-03", "Pacific/Auckland");
      server.use(http.get(url(`/projects/${PID}/retention`), c.handler));
      const view = render(<GovernanceSettings api={makeApi()} projectId={PID} />);
      onTestFinished(() => view.unmount());
      await loaded();
      const text = card("Capture methods").textContent;
      expect(text).toContain(EXPIRED("2026-12-03"));
      expect(text).not.toContain("Nothing else under these rules.");
    });
  }

  it("I1: a zone saved in the Retention part changes the card at once", async () => {
    chicagoAt("2026-12-04T02:00:00.000Z");
    serveZoned("2026-12-03", null);
    let stored: string | null = null;
    server.use(
      http.get(url(`/projects/${PID}/retention`), () => HttpResponse.json({ destroyAfter: null, timeZone: stored, due: [] })),
      http.put(url(`/projects/${PID}/time-zone`), async ({ request }) => {
        stored = ((await request.json()) as { timeZone: string | null }).timeZone;
        return HttpResponse.json({ timeZone: stored });
      }),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    await screen.findByText("Nothing is due for destruction.");
    expect(card("Capture methods").textContent).not.toContain("it expired on");
    const ret = card("Retention and destruction");
    const field = within(ret).getByRole("textbox", { name: "The project's time zone (protocol and retention dates)" });
    const user = userEvent.setup();
    await user.type(field, "Pacific/Auckland");
    await user.click(within(ret).getByRole("button", { name: "Save time zone" }));
    await waitFor(() => expect(card("Capture methods").textContent).toContain(EXPIRED("2026-12-03")));
  });
});

describe("FR-843: the due-for-destruction list after a save", () => {
  function serveDue(put: () => Response | undefined) {
    const state = { reads: 0, due: [] as Array<{ sourceId: string; title: string; assetIds: string[] }> };
    serve({ put });
    server.use(
      http.get(url(`/projects/${PID}/retention`), () => {
        state.reads += 1;
        return HttpResponse.json({ destroyAfter: null, timeZone: null, due: state.due });
      }),
    );
    return state;
  }
  async function edit(user: ReturnType<typeof userEvent.setup>) {
    const num = within(card("Protocol record")).getByRole("textbox", { name: "Protocol number" });
    await user.clear(num);
    await user.type(num, "IRB-2026-300");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
  }

  it("reads the list again after a successful save and shows the new answer", async () => {
    const state = serveDue(() => undefined);
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    await screen.findByText("Nothing is due for destruction.");
    state.due = [{ sourceId: "s1", title: "Interview audio", assetIds: ["a1"] }];
    await edit(userEvent.setup());
    await screen.findByText("Interview audio");
    expect(screen.queryByText("Nothing is due for destruction.")).toBeNull();
  });

  it("does not read the list again after a refused save", async () => {
    const state = serveDue(() => HttpResponse.json({ error: { code: "CONFLICT", message: "The rules changed since you opened them." } }, { status: 409 }));
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    await screen.findByText("Nothing is due for destruction.");
    const before = state.reads;
    await edit(userEvent.setup());
    await screen.findByRole("alert");
    await new Promise((r) => setTimeout(r, 50));
    expect(state.reads).toBe(before);
  });
});

describe("FR-843 follow-up: a re-read keeps a typed time zone", () => {
  it("a time zone typed and not saved is kept when a save of the rules re-reads the card", async () => {
    const reads = { n: 0 };
    serve();
    server.use(
      http.get(url(`/projects/${PID}/retention`), () => {
        reads.n += 1;
        return HttpResponse.json({ destroyAfter: null, timeZone: null, due: [] });
      }),
    );
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    await screen.findByText("Nothing is due for destruction.");
    const user = userEvent.setup();
    const name = "The project's time zone (protocol and retention dates)";
    await user.type(within(card("Retention and destruction")).getByRole("textbox", { name }), "Asia/Tokyo");
    const before = reads.n;
    const num = within(card("Protocol record")).getByRole("textbox", { name: "Protocol number" });
    await user.clear(num);
    await user.type(num, "IRB-2026-400");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(reads.n).toBe(before + 1));
    await screen.findByText("Nothing is due for destruction.");
    expect((within(card("Retention and destruction")).getByRole("textbox", { name }) as HTMLInputElement).value).toBe("Asia/Tokyo");
  });
});

describe("Processing location: the unencrypted copies of the helper's jobs (decision 38 b)", () => {
  const copyNotice = "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";
  const labelOf = (field: HTMLElement) => (field as HTMLInputElement).labels![0]!.textContent;

  it("the notice stands once under the card's first line, as the description of what the helper does", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} encrypted privateCopies />);
    await loaded();
    const proc = within(card("Processing location"));
    expect(proc.getByText(copyNotice).previousElementSibling?.textContent).toBe('Per operation: "local" (on this computer) or named vendors, separated by commas.');
    expect(proc.getAllByRole("textbox", { description: copyNotice }).map(labelOf)).toEqual(["Text recognition (OCR)", "Image viewing copies", "Video viewing copies", "Transcription"]);
    expect(proc.getAllByRole("textbox")).toHaveLength(7);
  });

  it("nothing is said for a project whose copies do not lie in the private folder, encrypted or not", async () => {
    serve();
    render(<GovernanceSettings api={makeApi()} projectId={PID} encrypted />);
    await loaded();
    const proc = within(card("Processing location"));
    expect(proc.queryByText(copyNotice)).toBeNull();
    expect(proc.getAllByRole("textbox").filter((f) => f.hasAttribute("aria-describedby"))).toEqual([]);
  });
});

describe("a rules file with an empty or unusual line: the screen stays (FR-1170)", () => {
  const raw = () => screen.getByRole("textbox", { name: "governance.yaml" }) as HTMLTextAreaElement;
  const field = (name: RegExp | string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
  const box = (name: RegExp | string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
  const leave = (input: HTMLInputElement, value: string) => {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  };
  const record = () => {
    fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), { target: { value: "Approved" } });
    fireEvent.change(screen.getByRole("textbox", { name: /Approved by/ }), { target: { value: "Ana" } });
    fireEvent.click(screen.getByRole("button", { name: "Record reason" }));
  };
  async function open(yaml: string) {
    const cap = serve({ yaml });
    render(<GovernanceSettings api={makeApi()} projectId={PID} />);
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "View governance.yaml" }));
    return cap;
  }
  const stands = () => expect(screen.getByRole("heading", { name: "Governance" })).toBeTruthy();

  const SECTIONS = ["residency", "processing", "identifiability", "consent", "retention", "audit", "encryption", "sharing", "protocol", "dmp"];
  const LISTS = ["profiles", "captureMethods", "acquireMethods", "exceptions", "vendors", "residency.allowed", "processing.ocr", "processing.metadata_lookup", "protocol.platforms", "dmp.formats", "consent.defaultLegalBasis"];
  const line = (path: string, v: string) => (path.includes(".") ? `${path.split(".")[0]}:\n  ${path.split(".")[1]}:${v}\n` : `${path}:${v}\n`);

  it.each([...SECTIONS, ...LISTS].flatMap((path) => ["", " text", " 5", " [a, null]", " { a: 1 }"].map((v) => [line(path, v)])))("it is shown for %j, saved so or typed so, with every control there", async (yaml) => {
    await open(yaml);
    stands();
    expect(raw().value).toBe(yaml);
    fireEvent.change(raw(), { target: { value: "audit: { enabled: true }\n" } });
    await waitFor(() => expect(box(/append-only/).checked).toBe(true));
    fireEvent.change(raw(), { target: { value: `# typed\n${yaml}` } });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 320)));
    stands();
    expect(raw().value).toBe(`# typed\n${yaml}`);
  });

  it("an empty section shows the defaults, loosening one asks for a reason, and the section is filled in", async () => {
    await open("# Ours\nconsent:\naudit: { enabled: true } # always\n");
    const status = box("Every source records its consent status");
    expect(status.checked).toBe(true);
    fireEvent.click(status);
    record();
    expect(raw().value).toBe("# Ours\nconsent:\n  requireStatus: false\naudit: { enabled: true } # always\n");
    expect(status.checked).toBe(false);
  });

  it.each([
    ["Protocol number", "protocol:\n  number: &n A1\ndmp:\n  repository: *n\n", "protocol:\n  number: null\ndmp:\n  repository: A1\n"],
    ["Repository", "protocol:\n  number: &n A1\ndmp:\n  repository: *n\n", "protocol:\n  number: &n A1\ndmp:\n  repository: null\n"],
    [/Default legal basis for records made from typed references/, "consent:\n  defaultLegalBasis:\n    reference-lookup: &b Public\n    web-page: *b\n", "consent:\n  defaultLegalBasis:\n    web-page: Public\n"],
  ])("%s is emptied where another line of the file points to its text, or it to theirs", async (name, before, after) => {
    await open(before);
    leave(field(name), "");
    stands();
    expect([field(name).value, raw().value]).toEqual(["", after]);
  });

  it("an edit that the file has no place for changes nothing, says so and shows the rules as they are", async () => {
    const yaml = "protocol: text\nconsent: [a]\n";
    await open(yaml);
    fireEvent.change(field("Protocol number"), { target: { value: "A1" } });
    stands();
    expect(screen.getByText("The rules could not be saved.")).toBeTruthy();
    expect([field("Protocol number").value, raw().value]).toEqual(["", yaml]);
    fireEvent.click(box("Every source records its consent status"));
    expect(screen.queryByText("The rules could not be saved.")).toBeTruthy();
    expect([screen.queryAllByRole("dialog").length, raw().value]).toEqual([0, yaml]);
  });

  it.each([
    ["an empty list", "processing:\n  metadata_lookup: # soon\nvendors: # none yet\n", "processing:\n  metadata_lookup:\n    - elicit\n    # soon\nvendors:\n  - id: elicit\n  # none yet\n"],
    ["an empty section", "processing:\n", "processing:\n  metadata_lookup:\n    - crossref\n    - openalex\n    - openlibrary\n    - loc\n    - elicit\nvendors:\n  - id: elicit\n"],
    ["a list that is an alias", "processing:\n  ocr: &l [ local ]\n  metadata_lookup: *l\n", "processing:\n  ocr: &l [ local ]\n  metadata_lookup: [ local, elicit ]\nvendors:\n  - id: elicit\n"],
    ["a list that another line repeats", "processing:\n  metadata_lookup: &l [ local ]\n  ocr: *l\n", "processing:\n  metadata_lookup: &l [ local, elicit ]\n  ocr: [ local ]\nvendors:\n  - id: elicit\n"],
  ])("Elicit is ticked in %s: only its own lines change", async (_, before, after) => {
    await open(before);
    fireEvent.click(box(/^Elicit/));
    record();
    stands();
    expect(raw().value).toBe(after);
  });

  it.each([
    ["vendors: &v\n  - id: elicit\n    dpa: true\nother: *v\n"],
    ["ours: &v\n  - id: elicit\n    dpa: true # signed\nvendors: *v\n"],
  ])("Elicit is ticked where it is declared already: the vendors stay letter for letter, and so do the lines that share them: %j", async (vendors) => {
    await open(`processing:\n  metadata_lookup: [ crossref ]\n${vendors}`);
    fireEvent.click(box(/^Elicit/));
    record();
    stands();
    expect(raw().value).toBe(`processing:\n  metadata_lookup: [ crossref, elicit ]\n${vendors}`);
  });

  it("an empty list of vendors in the saved file is still there when Elicit is ticked and unticked", async () => {
    const yaml = "processing:\n  metadata_lookup: [ crossref ]\nvendors: []\n";
    await open(yaml);
    fireEvent.click(box(/^Elicit/));
    record();
    expect(raw().value).toContain("id: elicit");
    fireEvent.click(box(/^Elicit/));
    expect(raw().value).toBe(yaml);
  });

  it("Elicit is unticked where another line points to its entry", async () => {
    await open("processing:\n  metadata_lookup: [ crossref, &e elicit ]\nvendors:\n  - id: *e\n");
    fireEvent.click(box(/^Elicit/));
    stands();
    expect(raw().value).toBe("processing:\n  metadata_lookup: [ crossref ]\nvendors:\n  - id: elicit\n");
  });

  it.each<[string, string, () => void]>([
    ["profiles", "profiles: gdpr # agreed\n", () => fireEvent.click(box("University IRB"))],
    ["profiles", "profiles:\n  gdpr: true # agreed\n", () => fireEvent.click(box("HIPAA"))],
    ["where the library may be stored", "residency:\n  allowed: device\n", () => fireEvent.click(box("Network storage"))],
    ["a list of vendors", "processing:\n  ocr: acme # agreed\n", () => leave(field("Text recognition (OCR)"), "local")],
    ["the lookups", "processing: { metadata_lookup: crossref }\n", () => fireEvent.click(box(/^Elicit/))],
    ["the platforms", "protocol:\n  platforms: { mastodon: yes }\n", () => leave(field("Platforms"), "youtube")],
    ["the formats", "dmp:\n  formats: 5\n", () => leave(field("Formats"), "csv")],
    ["the capture methods", "captureMethods: text\n", () => fireEvent.click(box(CAPTURE_LABEL.manual_upload))],
    ["the ways to get works", "acquireMethods: { a: 1 }\n", () => fireEvent.click(box(/^Free legal copies/))],
    ["a choice that is a list", "encryption:\n  atRest: [ required ]\n", () => fireEvent.change(screen.getByRole("combobox", { name: "Encryption at rest" }), { target: { value: "off" } })],
    ["a legal basis that is a list", "consent:\n  defaultLegalBasis:\n    web-page:\n      - Public interest # ethics 12\n", () => leave(field(WEB_PAGE_BASIS_LABEL), "Consent")],
    ["a legal basis that is a mapping", "consent:\n  defaultLegalBasis:\n    web-page: { a: 1 }\n", () => leave(field(WEB_PAGE_BASIS_LABEL), "Consent")],
    ["the legal basis for typed references, a list", "consent:\n  defaultLegalBasis:\n    reference-lookup: [ a ]\n", () => leave(field(/typed references/), "Consent")],
    ["the legal basis for web pages, emptied where the file names it twice", "a: &k web-page\nconsent:\n  defaultLegalBasis:\n    web-page: Public\n    *k : Public\n", () => leave(field(WEB_PAGE_BASIS_LABEL), "")],
    ["the legal basis for typed references, emptied where the file names it twice", "a: &k reference-lookup\nconsent:\n  defaultLegalBasis:\n    reference-lookup: Public\n    *k : Public\n", () => leave(field(/typed references/), "")],
  ])("what the screen cannot show is not written over, and the screen says so: %s, %j", async (_, yaml, edit) => {
    await open(yaml);
    edit();
    stands();
    expect(raw().value).toBe(yaml);
    expect(screen.queryAllByRole("dialog")).toEqual([]);
    expect(screen.getByText("The rules could not be saved.")).toBeTruthy();
  });

  it("a text that the rules did not take leaves the field, which shows the rules again", async () => {
    await open("protocol: text\nconsent: [ a ]\n");
    leave(field("Platforms"), "youtube");
    expect(field("Platforms").value).toBe("");
    leave(field(WEB_PAGE_BASIS_LABEL), "Public");
    expect(field(WEB_PAGE_BASIS_LABEL).value).toBe("");
  });

  it("a list that is a text is shown as empty, not as the defaults", async () => {
    await open("captureMethods: text\nacquireMethods: text\n");
    for (const m of CAPTURE_METHODS) expect(box(CAPTURE_LABEL[m]).checked, m).toBe(false);
    expect(box(/^Free legal copies/).checked).toBe(false);
  });

  it("a legal basis that is no text is shown as not there", async () => {
    await open("consent:\n  defaultLegalBasis: { web-page: 5, social-media: [ a ], reference-lookup: { a: 1 } }\n");
    expect([WEB_PAGE_BASIS_LABEL, SOCIAL_MEDIA_BASIS_LABEL, /typed references/].map((name) => field(name).value)).toEqual(["", "", ""]);
  });

  it.each([
    "profiles: [ __proto__ ]\n",
    "profiles: [ constructor, toString ]\n",
    "profiles: [ { toString: 1 }, null ]\n",
    "processing: { ocr: [ { toString: 1 } ] }\n",
    "protocol: { number: { toString: 1 }, expires: [ { toString: 1 } ] }\n",
    "encryption: { atRest: { toString: 1 } }\n",
  ])("names that every JavaScript object has are names like any other: %j", async (yaml) => {
    await open(yaml);
    stands();
    expect(raw().value).toBe(yaml);
  });

  it("an Elicit entry with an anchor is not the box's own, and stays when the box is unticked", async () => {
    await open("# Ours\n");
    fireEvent.change(raw(), { target: { value: "processing:\n  metadata_lookup: [ elicit ]\nvendors:\n  - &v { id: elicit }\n" } });
    await waitFor(() => expect(box(/^Elicit/).checked).toBe(true));
    fireEvent.click(box(/^Elicit/));
    expect(raw().value).toBe("processing:\n  metadata_lookup: []\nvendors:\n  - &v { id: elicit }\n");
  });

  it.each([
    ["with others", "vendors: &v\n  - id: elicit\n  - id: acme # agreed\nother: *v\n", "vendors: &v\n  - id: acme # agreed\nother:\n  - id: elicit\n  - id: acme # agreed\n"],
    ["alone", "vendors: &v\n  - id: elicit\nother: *v\n", "other:\n  - id: elicit\n"],
    ["alone, under a name that another line repeats", "&k vendors:\n  - id: elicit\nother: *k\n", "other: vendors\n"],
    ["by nobody, so that nothing there changes", "vendors: &v\n  - id: acme # agreed\nother: *v\n", "vendors: &v\n  - id: acme # agreed\nother: *v\n"],
  ])("Elicit is unticked where another line repeats the vendors, which name it %s: that line stays", async (_, before, after) => {
    const lookups = (list: string) => `processing:\n  metadata_lookup: ${list}\n`;
    await open("# Ours\n");
    fireEvent.change(raw(), { target: { value: `${lookups("[ crossref, elicit ]")}${before}` } });
    await waitFor(() => expect(box(/^Elicit/).checked).toBe(true));
    fireEvent.click(box(/^Elicit/));
    expect(raw().value).toBe(`${lookups("[ crossref ]")}${after}`);
    expect(screen.queryByText("The rules could not be saved.")).toBeNull();
  });

  it("Elicit ticked is not declared again where the name of its vendor is an alias", async () => {
    const yaml = (list: string) => `a: &e elicit\nprocessing:\n  metadata_lookup: ${list}\nvendors: [ { id: *e } ]\n`;
    await open(yaml("[ crossref ]"));
    fireEvent.click(box(/^Elicit/));
    record();
    expect(raw().value).toBe(yaml("[ crossref, elicit ]"));
  });

  it("a profile is not turned off where the file names the list twice", async () => {
    const yaml = "was: &k profiles\nprofiles: [ irb ]\n*k : [ gdpr ]\n";
    await open(yaml);
    fireEvent.click(box("GDPR"));
    expect(screen.getByText("The rules could not be saved.")).toBeTruthy();
    expect([screen.queryAllByRole("dialog").length, raw().value]).toEqual([0, yaml]);
  });

  it("a field whose name is an alias is emptied", async () => {
    await open("a: &k web-page\nconsent:\n  defaultLegalBasis:\n    *k : Public\n    x: y\n");
    expect(field(WEB_PAGE_BASIS_LABEL).value).toBe("Public");
    leave(field(WEB_PAGE_BASIS_LABEL), "");
    expect([field(WEB_PAGE_BASIS_LABEL).value, raw().value]).toEqual(["", "a: &k web-page\nconsent:\n  defaultLegalBasis:\n    x: y\n"]);
  });

  // FR-1187 1: what a list field cannot show stays in the file, in its place and as it is written.
  const kept = "    # Ours\n    - acme: { dpa: true } # agreed\n      region: EU\n";
  it.each([
    ["a name added", `${kept}    - local\n`, "local", "local, vendor-b", `${kept}    - local\n    - vendor-b\n`],
    ["a name taken out before it", `    - local\n${kept}    - vendor-b\n`, "local, vendor-b", "vendor-b", `${kept}    - vendor-b\n`],
    ["the names in another order", `    - local\n${kept}    - vendor-b\n`, "local, vendor-b", "vendor-b, local", `    - vendor-b\n    - local\n${kept}`],
    ["the field emptied", `${kept}    - local\n`, "local", "", kept],
    ["a list in the list", "    - [ a, b ] # two\n    - local\n", "local", "local, vendor-b", "    - [ a, b ] # two\n    - local\n    - vendor-b\n"],
    ["an empty entry, a number and a name with a comma", '    - null # later\n    - 5\n    - "Smith, Jones"\n    - ""\n', "5, Smith, Jones", "5, Smith, Jones, vendor-b", '    - null # later\n    - 5\n    - "Smith, Jones"\n    - ""\n    - vendor-b\n'],
  ])("a list field keeps what it cannot show: %s", async (_, before, shown, typed, after) => {
    const yaml = (list: string) => `processing:\n  ocr:\n${list}audit: { enabled: true } # always\n`;
    await open(yaml(before));
    const ocr = field("Text recognition (OCR)");
    expect(ocr.value).toBe(shown);
    leave(ocr, typed);
    if (screen.queryByRole("dialog")) record();
    expect(raw().value).toBe(yaml(after));
    expect(raw().value).not.toContain("[object");
    expect(ocr.value).toBe(typed);
  });

  it("a name taken out beside a mapping is no loosening; a name added is one, and the save sends the mapping", async () => {
    const cap = await open("processing:\n  ocr: [ { a: 1 }, local, vendor-b ]\n");
    leave(field("Text recognition (OCR)"), "local");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(raw().value).toBe("processing:\n  ocr: [ { a: 1 }, local ]\n");
    leave(field("Text recognition (OCR)"), "local, vendor-c");
    record();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(cap.puts.map((p) => p.body.yaml)).toEqual(["processing:\n  ocr: [ { a: 1 }, local, vendor-c ]\n"]));
  });

  // An empty entry left alone in the list would count as a value there: no reason asked, or every platform refused.
  it.each([
    ["Formats", "profiles: [ dmp ]\ndmp:\n  formats: ", "[ csv, '' ]", "csv", 'Funder DMP requires "a value" for dmp.formats. Setting it to [] is recorded as an exception with your reason.'],
    ["Platforms", "protocol:\n  platforms: ", "[ x, '', null ]", "x", "Setting protocol.platforms to [] loosens the project's rules, so it needs a reason."],
  ])("a list field emptied leaves no empty entry behind, and asks for a reason: %s", async (name, start, list, shown, message) => {
    await open(`${start}${list}\n`);
    expect(field(name).value).toBe(shown);
    leave(field(name), "");
    expect(within(screen.getByRole("dialog")).getByText(message)).toBeTruthy();
    record();
    expect(raw().value.startsWith(`${start}[]\n`)).toBe(true);
    expect(field(name).value).toBe("");
  });

  it("a mapping that holds itself stops the edit: the file stays and the screen says so", async () => {
    const yaml = "processing:\n  ocr: [ &a { self: *a }, local ]\n";
    await open(yaml);
    leave(field("Text recognition (OCR)"), "local, vendor-b");
    expect(raw().value).toBe(yaml);
    expect(screen.getByText("The rules could not be saved.")).toBeTruthy();
    expect(field("Text recognition (OCR)").value).toBe("local");
  });

  // FR-1187 2
  it.each(["[ local, ]", "[ local, null, acme ]", '[ "", local ]', '[ " local ", "a,b", "a", "b" ]', "[ { a: 1 }, [ b ], 5 ]", '[ "a\\nb", "," ]', "[ a, b, \"a, b\" ]", "[]", ""])("a list field left without typing changes nothing: %s", async (list) => {
    const yaml = `protocol:\n  platforms:   ${list}\n  populations:   ${list}\nprocessing: { ocr:   ${list} }\ndmp: { formats:   ${list} }\n`;
    await open(yaml);
    for (const name of ["Text recognition (OCR)", "Platforms", "Populations", "Formats"]) {
      fireEvent.keyDown(field(name), { key: "Enter" });
      fireEvent.blur(field(name));
    }
    expect([screen.queryAllByRole("dialog").length, screen.queryByText("The rules could not be saved."), raw().value]).toEqual([0, null, yaml]);
  });

  // FR-1187 3
  it.each([
    ["consent.requireStatus", "Every source records its consent status"],
    ["identifiability.containsIdentifiable", "This project holds identifiable data"],
    ["audit.enabled", /append-only/],
  ] as const)("an empty yes/no rule shows the default, as an empty section does, and turning it off asks for a reason: %s", async (path, name) => {
    const [section, key] = path.split(".");
    await open(`${section}:\n  ${key}: # soon\n`);
    expect(box(name).checked).toBe(true);
    fireEvent.click(box(name));
    record();
    expect(raw().value).toBe(`${section}:\n  ${key}: false # soon\n`);
    expect(box(name).checked).toBe(false);
  });

  it("an empty yes/no rule whose default is off shows as off, and a text in one is not taken for the default", async () => {
    await open("protocol: { requireBeforeCapture: }\naudit: { enabled: text }\n");
    expect([box("A protocol record is required before capture").checked, box(/append-only/).checked]).toEqual([false, false]);
  });

  it.each([
    ["University IRB", "audit.enabled"],
    ["University IRB", "identifiability.pseudonymizeFileNames"],
    ["University IRB", "protocol.requireBeforeCapture"],
    ["GDPR", "consent.requireLegalBasis"],
    ["GDPR", "audit.enabled"],
    ["HIPAA", "audit.enabled"],
  ])("a profile turned on fills in an empty yes/no rule it requires: %s, %s", async (profile, path) => {
    const [section, key] = path.split(".");
    await open(`${section}:\n  ${key}: # soon\n`);
    fireEvent.click(box(profile));
    expect(raw().value.startsWith(`${section}:\n  ${key}: true # soon\n`)).toBe(true);
    expect(getPath(parseGovernanceWithWarnings(raw().value).config, path)).toBe(true);
  });

  const level = (name: string) => (screen.getByRole("combobox", { name }) as HTMLSelectElement).value;
  const quiet = () => expect([screen.queryAllByRole("dialog").length, screen.queryByText("The rules could not be saved.")]).toEqual([0, null]);

  it.each([
    ["University IRB", "audit:\n", "audit:\n  enabled: true\n", "audit.enabled", true],
    ["University IRB", "identifiability:\n", "identifiability:\n  pseudonymizeFileNames: true\n", "identifiability.pseudonymizeFileNames", true],
    ["GDPR", "consent:\n", "consent:\n  requireLegalBasis: true\n", "consent.requireLegalBasis", true],
    ["GDPR", "audit:\n", "audit:\n  enabled: true\n", "audit.enabled", true],
    ["HIPAA", "audit:\n", "audit:\n  enabled: true\n", "audit.enabled", true],
    ["HIPAA", "audit: # soon\n", "audit:\n  enabled: true\n  # soon\n", "audit.enabled", true],
    ["HIPAA", "audit: ~\n", "audit:\n  enabled: true\n", "audit.enabled", true],
    ["HIPAA", "encryption:\n", "encryption:\n  atRest: required\n", "encryption.atRest", "required"],
    ["HIPAA", "encryption:\n  atRest: # soon\n", "encryption:\n  atRest: required # soon\n", "encryption.atRest", "required"],
    ["HIPAA", "sharing:\n  locationMetadata: # soon\n", "sharing:\n  locationMetadata: strip # soon\n", "sharing.locationMetadata", "strip"],
  ] as const)("a profile turned on fills in an empty section or level it requires: %s, %j", async (profile, yaml, written, path, value) => {
    await open(yaml);
    fireEvent.click(box(profile));
    quiet();
    expect(raw().value.startsWith(written)).toBe(true);
    expect(getPath(parseGovernanceWithWarnings(raw().value).config, path)).toBe(value);
  });

  it("HIPAA turned on over empty level lines shows what it wrote", async () => {
    await open("encryption:\n  atRest:\nsharing:\n  locationMetadata:\n");
    expect([level("Encryption at rest"), level("Location metadata in shared copies")]).toEqual(["required", "coarsen"]);
    fireEvent.click(box("HIPAA"));
    quiet();
    expect(raw().value).toBe("encryption:\n  atRest: required\nsharing:\n  locationMetadata: strip\nprofiles:\n  - hipaa\n");
    await waitFor(() => expect([level("Encryption at rest"), level("Location metadata in shared copies")]).toEqual(["required", "strip"]));
  });

  it("empty sections on one line are filled in too, and the service can read the file", async () => {
    await open("{ encryption: , audit: }\n");
    fireEvent.click(box("HIPAA"));
    quiet();
    const { config } = parseGovernanceWithWarnings(raw().value);
    expect([config.encryption.atRest, config.audit.enabled, config.sharing.locationMetadata]).toEqual(["required", true, "strip"]);
  });

  it("sections that point to one empty line are filled in where the profile requires something of them", async () => {
    await open("audit: &n\nencryption: *n\nretention: *n\n");
    fireEvent.click(box("HIPAA"));
    quiet();
    const now = parse(raw().value) as Record<string, unknown>;
    expect([now["audit"], now["encryption"], now["retention"]]).toEqual([{ enabled: true }, { atRest: "required" }, null]);
  });

  it.each(["audit: text\n", "audit: [ a ]\n", "encryption: text\n"])("a section that holds a text or a list is not taken for an empty one: %j", async (yaml) => {
    await open(yaml);
    fireEvent.click(box("HIPAA"));
    quiet();
    expect(raw().value).toBe(`${yaml}profiles:\n  - hipaa\nsharing:\n  locationMetadata: strip\n`);
  });

  it.each([
    ["HIPAA", "residency:\n", "residency:\nprofiles:\n  - hipaa\nsharing:\n  locationMetadata: strip\n"],
    ["HIPAA", "residency:\n  allowed:\n", "residency:\n  allowed:\nprofiles:\n  - hipaa\nsharing:\n  locationMetadata: strip\n"],
    ["Funder DMP", "dmp:\n", "dmp:\nprofiles:\n  - dmp\n"],
    ["Funder DMP", "dmp:\n  repository:\nretention:\n", "dmp:\n  repository:\nretention:\nprofiles:\n  - dmp\n"],
  ])("an empty line the profile names no value for stays for the person: %s, %j", async (profile, yaml, after) => {
    await open(yaml);
    fireEvent.click(box(profile));
    quiet();
    expect(raw().value).toBe(after);
  });

  it("a value that stands is raised only where it asks for less", async () => {
    await open("encryption: { atRest: off } # ours\nsharing: { locationMetadata: strip } # ours\naudit: { enabled: true } # ours\n");
    fireEvent.click(box("HIPAA"));
    quiet();
    expect(raw().value).toBe("encryption: { atRest: required } # ours\nsharing: { locationMetadata: strip } # ours\naudit: { enabled: true } # ours\nprofiles:\n  - hipaa\n");
  });

  it.each(["audit:\n", "encryption:\n  atRest:\n", "sharing:\n  locationMetadata:\n"])("an empty section or level opened and left alone stays as it is, shown at its default: %j", async (yaml) => {
    await open(yaml);
    expect([box(/append-only/).checked, level("Encryption at rest"), level("Location metadata in shared copies")]).toEqual([true, "required", "coarsen"]);
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(raw().value).toBe(yaml);
    quiet();
  });

  // FR-1187 4
  it.each(["vendors: acme # agreed\n", "vendors: { id: acme }\n", "v: &v acme\nvendors: *v\n"])("Elicit is not ticked where the vendors are no list, and the screen says so: %j", async (vendors) => {
    const yaml = `processing:\n  metadata_lookup: [ crossref ]\n${vendors}`;
    await open(yaml);
    fireEvent.click(box(/^Elicit/));
    expect([screen.queryAllByRole("dialog").length, box(/^Elicit/).checked, raw().value]).toEqual([0, false, yaml]);
    expect(screen.getByText("The rules could not be saved.")).toBeTruthy();
  });

  // FR-1187 5
  it.each([
    ["a list", "    manual-upload: [ a ] # ethics 12\n", "", "Consent"],
    ["a mapping", "    manual-upload: { a: 1 }\n", "", "Consent"],
    ["a list under the old name", "    manual_upload: [ a ]\n", "", "Consent"],
    ["a list that another line has", "    x: &l [ a ]\n    manual-upload: *l\n", "", "Consent"],
    ["a list under the old name beside a text", "    manual-upload: Public\n    manual_upload: [ a ]\n", "Public", "Consent"],
    ["the same, emptied", "    manual-upload: Public\n    manual_upload: [ a ]\n", "Public", ""],
  ])("the legal basis for files a person adds is not written over what its field does not show: %s", async (_, lines, shown, typed) => {
    const yaml = `consent:\n  defaultLegalBasis:\n${lines}`;
    await open(yaml);
    expect(field(FILES_BASIS_LABEL).value).toBe(shown);
    leave(field(FILES_BASIS_LABEL), typed);
    expect([screen.queryAllByRole("dialog").length, field(FILES_BASIS_LABEL).value, raw().value]).toEqual([0, shown, yaml]);
    expect(screen.getByText("The rules could not be saved.")).toBeTruthy();
  });
});
