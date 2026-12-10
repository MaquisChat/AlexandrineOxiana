/**
 * Optional tools (Task 48b; R126, R133, R152, R156, R158): the app does not bundle these, so this
 * screen lists each one from the media helper's catalogue (GET /tools) with what it is for, what
 * stops working without it, its download size and whether it is installed, and installs, updates or
 * removes it as a job of the service (POST /tools/:id/:action; progress read from GET /tools/jobs/:id).
 *
 * - Only tools a feature of the app uses are offered (R158): a speech model the app does not accept
 *   is not listed, unless the app installed it earlier, when it can only be removed.
 * - A tool the catalogue marks unavailable on this computer (OCR today) is shown with its reason and
 *   cannot be installed. The video downloader and the JavaScript runtime it needs are one choice.
 * - Downloading contacts only the servers that host each tool (the hosts come from the catalogue, when
 *   it lists them) and sends nothing about projects or the researcher (R7).
 * - Without ffmpeg, media that carries a location stays "proxy pending" and is left out of exports
 *   (R83, R90 c): said once, by the catalogue's text or else by this screen.
 * - Jobs (R99): progress is visible; the live region speaks at the start, half way and the end only;
 *   an install or update can be stopped (a remove cannot); after a stop the catalogue is read again
 *   and the screen says what is installed now, part by part. Leaving and coming back (or a reload)
 *   finds a running job again, because the catalogue carries each tool's latest job. One request per
 *   action; answers that arrive after the screen was left, or after a newer reading, are dropped;
 *   every failure is said in plain words, and its Try again repeats exactly what failed.
 * - Whole channels (Task 9): the section "While downloads or transcriptions run" holds the switch "Keep this Mac awake
 *   while downloads or transcriptions run" (GET/PUT /settings/background; on by default), saved at once.
 */
import { KEEP_AWAKE_TEXT, type ToolAction, type ToolId, type ToolInfo, type ToolJob } from "@ao/shared";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { backgroundApi, type BackgroundApi } from "../api/background";
import { ApiClientError, type ApiClient } from "../api/client";
import { FIRST_READ_TIMEOUT_MS, isNoAnswerInTime, readWithin } from "../api/firstRead";
import { errorText } from "../api/library";
import { DEFAULT_SPEECH_MODEL, describeHosts, formatSize, hostsOf, PUBLISHER_SERVERS, remainingOf, speechSize, toolsApi, toolsErrorText, usedByApp, type ToolsApi } from "../api/tools";
import { recordToolsScreenSeen, type FirstUseMemory } from "../components/FirstUseTools";
import { ChoiceDialog } from "../components/ReasonDialog";
import { SavedSwitch } from "../components/SavedSwitch";
import { TryAgain } from "../components/TryAgain";
import { UserText } from "../components/UserText";
import { desktopShell, type DownloadLocation } from "../desktopShell";
import type { AppLocation } from "../navigation";
import "./GovernanceScreens.css";
import "./ToolsSetup.css";

const GROUPS: Array<{ id: ToolInfo["group"]; title: string; hint: string }> = [
  { id: "speech", title: "Speech recognition", hint: "Speech models turn recordings into transcripts. Bigger models are slower and more accurate." },
  { id: "capture", title: "Saving from the web", hint: "Downloaders save videos and picture posts from the links you capture." },
  // R671: as the worker's catalogue says it (toolpins.py, the ffmpeg tool's purpose).
  { id: "media", title: "Video conversion", hint: "Joins the best picture and sound when videos are downloaded, and makes viewing copies of videos, including copies that leave out or coarsen a recorded location." },
  { id: "documents", title: "Scanned documents", hint: "Reads the text of scanned pages so they can be searched." },
];

/** Speed and accuracy of each speech model the app accepts, in plain words. */
const SPEECH_HINT: Record<string, string> = {
  tiny: "Quickest and least accurate: for trying things out.",
  small: "Fast, and less accurate than the medium model.",
  medium: "More accurate than the small model, and slower.",
  "large-v3": "Slowest and most accurate: for difficult recordings, on a fast computer.",
};

const FFMPEG_WITHOUT =
  "Without ffmpeg, media that carries a location stays “proxy pending”: its viewing copy, with the location coarsened or removed, is not made, and the media is left out of exports.";

const VERB: Record<ToolAction, { doing: string; done: string }> = {
  install: { doing: "Installing", done: "installed" },
  update: { doing: "Updating", done: "updated" },
  remove: { doing: "Removing", done: "removed" },
};

type Mark = "start" | "half" | "stopping" | "end";

/** A failed request on one tool, and what its Try again repeats (exactly the request that failed). */
interface RequestError {
  text: string;
  retry?: { label: string; run: () => void };
}

/** One spoken message: the tool's name is catalogue text (UserText), the rest fixed words. */
interface Said {
  lead: string;
  name: string;
  tail: string;
}

/** What is on this computer now, from the catalogue, part by part for a tool of several parts. */
function installedNow(t: ToolInfo): string {
  if (t.components.length > 1) return `${t.components.map((c) => `${c.name} is ${c.installed ? "installed" : "not installed"}`).join("; ")}.`;
  return `${t.name} is ${t.installed ? "installed" : "not installed"}.`;
}

/** The route's wrapper: one api object per client; `?tool=<id>` brings that tool into view. */
export function ToolsSetupRoute({ client, loc, memory }: { client: ApiClient; loc: AppLocation; memory?: FirstUseMemory }) {
  const api = useMemo(() => toolsApi(client), [client]);
  const background = useMemo(() => backgroundApi(client), [client]);
  // Reaching this screen, by whatever route, answers the first-use question (R163, R164).
  useEffect(() => recordToolsScreenSeen(memory), [memory]);
  const focusTool = new URLSearchParams(loc.search).get("tool") ?? undefined;
  return <ToolsSetup api={api} background={background} {...(focusTool ? { focusTool } : {})} />;
}

function DownloadLocationSetting() {
  const shell = desktopShell();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [location, setLocation] = useState<DownloadLocation | null>(null);
  const [candidate, setCandidate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const refreshing = useRef(false);
  const selectionVersion = useRef(0);

  useEffect(() => {
    if (!shell?.getDownloadLocation || !shell.setDownloadLocation) return;
    let current = true;
    void shell.getDownloadLocation().then((value) => {
      if (current) setLocation(value);
    }).catch(() => {}); // Older shells do not register these commands.
    return () => { current = false; };
  }, [shell]);

  const custom = location?.custom;
  useEffect(() => {
    const read = shell?.getDownloadLocation;
    if (!custom || busy || !read) return;
    let current = true;
    const refresh = async () => {
      if (document.hidden || refreshing.current) return;
      refreshing.current = true;
      const version = selectionVersion.current;
      try {
        const status = await read();
        if (current && version === selectionVersion.current) setLocation(status);
      } catch {
        // Keep the last known status until a later read succeeds.
      } finally {
        refreshing.current = false;
      }
    };
    const timer = setInterval(refresh, 10_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [shell, custom, busy]);

  if (!location || !shell?.setDownloadLocation) return null;
  const choose = async () => {
    setBusy(true);
    try {
      const path = await shell.pickFolder("Choose folder…");
      if (path !== null) {
        setCandidate(path);
        setInvalid(false);
      }
    } catch {
      setInvalid(true);
    } finally {
      setBusy(false);
    }
  };
  const save = async (folder: string | null, from: HTMLButtonElement) => {
    selectionVersion.current++;
    setBusy(true);
    try {
      const saved = await shell.setDownloadLocation!(folder);
      if (saved && (document.activeElement === from || document.activeElement === document.body)) heading.current?.focus();
      setLocation(saved);
      setCandidate(null);
      setInvalid(false);
    } catch {
      setInvalid(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ao-tools__group" aria-labelledby={titleId}>
      <h2 id={titleId} ref={heading} tabIndex={-1}>Download location</h2>
      <div aria-live="polite">
        {location.pending || !location.available ? <UserText as="p">{location.folder}</UserText> : (
          <p>Optional tools and speech models are stored in <UserText>{location.folder}</UserText>.</p>
        )}
        {location.pending ? <p>Quit and reopen the app to use this folder. Existing downloads stay where they are.</p> : null}
        {!location.available ? <p>The download folder is unavailable. Reconnect the drive or choose another folder.</p> : null}
        {candidate !== null ? <UserText as="p">{candidate}</UserText> : null}
      </div>
      {invalid ? <p role="alert">Choose a folder on a local drive you can write to.</p> : null}
      <div className="ao-actions">
        <button type="button" disabled={busy} onClick={() => void choose()}>Choose folder…</button>
        {candidate !== null ? <button type="button" disabled={busy} onClick={(e) => void save(candidate, e.currentTarget)}>Use this folder</button> : null}
        {location.custom ? <button type="button" disabled={busy} onClick={(e) => void save(null, e.currentTarget)}>Use this Mac</button> : null}
      </div>
    </section>
  );
}

/** The service refused a change because the setting's file (background.json) cannot be read (Task 68, R692). */
const backgroundUnreadable = (e: unknown): e is ApiClientError => e instanceof ApiClientError && e.code === "UNAVAILABLE" && e.reason === "background";

/**
 * Whole channels (Task 9): keeping the Mac awake while either list runs (Task 7's setting), saved at once.
 * FR-774 (Task 68's pattern): the service answers the default for a file it cannot read and refuses to save over it; at
 * that refusal the reset is offered. Confirmed, one request sets the file aside; the setting is then read again from
 * the service (not assumed) and focus goes to the section's heading. A failed reset says so in its dialog and leaves
 * the offer.
 */
function KeepAwake({ background, firstReadMs }: { background: Pick<BackgroundApi, "settings" | "setSettings" | "resetSettings">; firstReadMs: number }) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  /** Moves on after a reset: the switch is drawn afresh and reads the setting again from the service. */
  const [readAfterReset, setReadAfterReset] = useState(0);
  const read = useCallback(async (signal: AbortSignal) => (await background.settings({ signal })).keepAwake !== false, [background]);
  const save = useCallback(async (on: boolean) => (await background.setSettings({ keepAwake: on })).keepAwake !== false, [background]);
  const [unreadable, setUnreadable] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetDone, setResetDone] = useState(false);
  /** A reset in flight (a ref: a double press fires before the button re-renders, R113). */
  const resetNow = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // After a reset, focus goes to the section's heading once the dialog has closed (and restored its own).
  const [focusHeading, setFocusHeading] = useState(0);
  useEffect(() => {
    if (focusHeading > 0) heading.current?.focus();
  }, [focusHeading]);
  const onSaveFailed = useCallback((e: unknown) => {
    // The offer belongs to the refusal it stands in (one alert): another refusal has none. The refusal itself is said
    // in the usual words, which give the service's own sentence alone (FR-779).
    const unreadable = backgroundUnreadable(e);
    setUnreadable(unreadable);
    if (unreadable) setResetDone(false);
    return undefined;
  }, []);
  const onSaved = useCallback(() => setUnreadable(false), []);
  const reset = async () => {
    if (resetNow.current) return;
    resetNow.current = true;
    setResetBusy(true);
    setResetError(null);
    try {
      await background.resetSettings();
      if (!live.current) return;
      setResetOpen(false);
      setUnreadable(false);
      setResetDone(true);
      setReadAfterReset((n) => n + 1);
      setFocusHeading((n) => n + 1);
    } catch (e) {
      if (live.current) setResetError(errorText(e, "The setting for keeping this Mac awake could not be reset."));
    } finally {
      resetNow.current = false;
      if (live.current) setResetBusy(false);
    }
  };
  return (
    <section className="ao-tools__group" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        {KEEP_AWAKE_TEXT.heading}
      </h2>
      <SavedSwitch
        key={readAfterReset}
        label={KEEP_AWAKE_TEXT.label}
        hint={KEEP_AWAKE_TEXT.hint}
        read={read}
        save={save}
        focusTo={heading}
        firstReadMs={firstReadMs}
        onSaveFailed={onSaveFailed}
        onSaved={onSaved}
        // One alert (review Minor 3, as the appearance screen): the refusal's sentence, then the offer with its button.
        errorMore={
          unreadable ? (
            <>
              <p>The setting for keeping this Mac awake on this computer could not be read, so no change can be saved. If this does not go away, reset it.</p>
              <button
                type="button"
                onClick={() => {
                  setResetError(null);
                  setResetOpen(true);
                }}
              >
                Reset the setting for keeping this Mac awake…
              </button>
            </>
          ) : undefined
        }
      />
      {resetDone ? (
        <p role="status" className="ao-hint">
          The setting for keeping this Mac awake was reset.
        </p>
      ) : null}
      {resetOpen ? (
        <ChoiceDialog title="Reset the setting for keeping this Mac awake?" action="Reset the setting" busy={resetBusy} onConfirm={() => void reset()} onCancel={() => setResetOpen(false)}>
          <p>This app&apos;s setting for keeping this Mac awake on this computer cannot be read. Resetting it puts the setting back to its default, on.</p>
          <p>The unreadable setting is not deleted: it is kept, renamed, in the app&apos;s settings folder.</p>
          {resetError ? (
            <p role="alert" className="ao-warning">
              {resetError}
            </p>
          ) : null}
        </ChoiceDialog>
      ) : null}
    </section>
  );
}

/**
 * `firstReadMs` (FR-756, R579): how long a reading of the catalogue is waited for before it is given up (smaller in tests).
 * `background` (whole channels, Task 9): the keep-awake setting is read and saved through it; left out, its section is not shown.
 */
export function ToolsSetup({
  api,
  pollMs = 1000,
  focusTool,
  firstReadMs = FIRST_READ_TIMEOUT_MS,
  background,
}: {
  api: ToolsApi;
  pollMs?: number;
  focusTool?: string;
  firstReadMs?: number;
  background?: Pick<BackgroundApi, "settings" | "setSettings" | "resetSettings">;
}) {
  const ids = useId();
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [reqErrors, setReqErrors] = useState<Partial<Record<ToolId, RequestError>>>({});
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  /** Tools whose job was just stopped, while the catalogue is read again. */
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState<{ n: number; said: Said[] }>({ n: 0, said: [] });

  const alive = useRef(true);
  const aborts = useRef(new Set<AbortController>());
  const loadSeq = useRef(0);
  const inFlight = useRef(new Set<string>());
  /** What the live region has said for each job. */
  const marks = useRef(new Map<string, Set<Mark>>());
  /** Jobs started from this screen (announced from their start); others are seen silently first. */
  const startedHere = useRef(new Set<string>());
  const headings = useRef(new Map<string, HTMLHeadingElement>());
  const focused = useRef(false);
  const wasRunning = useRef(new Set<string>());

  const controller = () => {
    const ac = new AbortController();
    aborts.current.add(ac);
    return ac;
  };
  const release = (ac: AbortController) => void aborts.current.delete(ac);

  useEffect(() => {
    alive.current = true;
    const pending = aborts.current;
    return () => {
      alive.current = false;
      for (const ac of pending) ac.abort();
    };
  }, []);

  /** Reads the catalogue; only the newest reading is kept. */
  const load = useCallback(async () => {
    const my = ++loadSeq.current;
    const ac = controller();
    try {
      // FR-756: a reading that never settles is given up after `firstReadMs` (its request cancelled).
      const r = await readWithin((signal) => api.catalogue(signal), firstReadMs, ac.signal);
      if (!alive.current || my !== loadSeq.current) return;
      setTools(Array.isArray(r.tools) ? r.tools : []);
      setLoadError(null);
    } catch (err) {
      if (!alive.current || my !== loadSeq.current) return;
      // Given up at the limit: its own sentence alone, not run together with "could not be reached" (R586 M5).
      setLoadError(isNoAnswerInTime(err) ? (err as Error).message : toolsErrorText(err, "The list of optional tools could not be read."));
    } finally {
      release(ac);
    }
  }, [api, firstReadMs]);

  useEffect(() => {
    void load();
  }, [load]);

  /** A job's newest state, from this screen's own request: it supersedes any reading still on its way. */
  const putJob = (job: ToolJob) => {
    loadSeq.current++;
    setTools((ts) => ts && ts.map((t) => (t.id === job.toolId && (!t.job || t.job.jobId === job.jobId || job.status === "running") ? { ...t, job } : t)));
  };

  // Progress of the running jobs: read every `pollMs`, one round at a time; a finished job reloads the catalogue.
  const runningKey = (tools ?? [])
    .filter((t) => t.job?.status === "running")
    .map((t) => t.job!.jobId)
    .join(",");
  useEffect(() => {
    if (!runningKey) return;
    const jobIds = runningKey.split(",");
    let stopped = false;
    let reading = false;
    const ac = new AbortController();
    const tick = async () => {
      if (reading || stopped) return;
      reading = true;
      try {
        const got = await Promise.all(jobIds.map((id) => api.job(id, ac.signal).then((j) => ({ id, j }), () => ({ id, j: undefined as ToolJob | undefined }))));
        if (stopped || !alive.current) return;
        const fresh = got.filter((g): g is { id: string; j: ToolJob } => !!g.j && g.j.jobId === g.id);
        if (fresh.length) {
          setTools((ts) =>
            ts &&
            ts.map((t) => {
              const f = fresh.find((g) => g.j.toolId === t.id && t.job?.jobId === g.id);
              return f ? { ...t, job: f.j } : t;
            }),
          );
        }
        // Ended, or no longer known to the service (it restarted): the catalogue says what is installed
        // now, and a stopped job's card waits for it before it says anything.
        const ended = got.filter((g) => !g.j || g.j.status !== "running");
        if (ended.length) {
          const ids = ended.map((g) => g.j?.toolId).filter((x): x is ToolId => !!x);
          for (const id of ids) setIn(setChecking, id, true);
          await load();
          if (alive.current) for (const id of ids) setIn(setChecking, id, false);
        }
      } finally {
        reading = false;
      }
    };
    const t = setInterval(() => void tick(), pollMs);
    return () => {
      stopped = true;
      clearInterval(t);
      ac.abort();
    };
  }, [runningKey, pollMs, api, load]);

  // The live region: the start, half way and the end of each job, never every step; every change
  // seen in one reading is said (not only the last).
  useEffect(() => {
    if (!tools) return;
    const said: Said[] = [];
    for (const t of tools) {
      const j = t.job;
      if (!j) continue;
      let m = marks.current.get(j.jobId);
      const v = VERB[j.action] ?? VERB.install;
      if (!m) {
        m = new Set();
        marks.current.set(j.jobId, m);
        if (!startedHere.current.has(j.jobId)) {
          // Seen first in a reading (after coming back): what has happened so far is not announced again.
          m.add("start");
          if (j.progress >= 0.5) m.add("half");
          if (j.status !== "running") m.add("end");
        }
      }
      let say: Said | undefined;
      if (!m.has("start")) {
        m.add("start");
        say = { lead: `${v.doing} `, name: t.name, tail: " started." };
      }
      if (j.status === "running" && j.cancelRequested && !m.has("stopping")) {
        m.add("stopping");
        say = { lead: "Stopping ", name: t.name, tail: "." };
      }
      if (j.status === "running" && !j.cancelRequested && j.progress >= 0.5 && !m.has("half")) {
        m.add("half");
        say = { lead: `${v.doing} `, name: t.name, tail: ": half way." };
      }
      if (j.status !== "running" && !m.has("end")) {
        m.add("end");
        m.add("half");
        if (j.status === "done" && j.cancelRequested) say = { lead: "", name: t.name, tail: ` is ${v.done}: it finished before the stop took effect.` };
        else if (j.status === "done") say = { lead: "", name: t.name, tail: ` is ${v.done}.` };
        else if (j.status === "cancelled") say = { lead: `${v.doing} `, name: t.name, tail: " was stopped." };
        else say = { lead: `${v.doing} `, name: t.name, tail: " did not finish." };
      }
      if (say) said.push(say);
    }
    if (said.length) setAnnouncement((a) => ({ n: a.n + 1, said }));
  }, [tools]);

  // Focus is not left on nothing when a job's Cancel button goes away: it moves to the tool's heading.
  useEffect(() => {
    if (!tools) return;
    const now = new Set(tools.filter((t) => t.job?.status === "running").map((t) => t.id));
    for (const id of wasRunning.current) {
      if (!now.has(id as ToolId) && (document.activeElement === document.body || document.activeElement === null)) headings.current.get(id)?.focus();
    }
    wasRunning.current = now;
  }, [tools]);

  // `?tool=<id>`: that tool's heading, once.
  useEffect(() => {
    if (!tools || !focusTool || focused.current) return;
    const h = headings.current.get(focusTool);
    if (!h) return;
    focused.current = true;
    h.scrollIntoView?.({ block: "start" });
    h.focus();
  }, [tools, focusTool]);

  const setIn = (set: (f: (s: ReadonlySet<string>) => ReadonlySet<string>) => void, key: string, on: boolean) =>
    set((b) => {
      const n = new Set(b);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  const clearError = (id: ToolId) => setReqErrors(({ [id]: _gone, ...rest }) => rest);

  const act = async (t: ToolInfo, action: ToolAction) => {
    const key = `${t.id}:act`;
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setIn(setBusy, key, true);
    clearError(t.id);
    const ac = controller();
    try {
      const job = await api.start(t.id, action, ac.signal);
      if (!alive.current) return;
      startedHere.current.add(job.jobId);
      putJob(job);
      headings.current.get(t.id)?.focus();
    } catch (err) {
      if (!alive.current) return;
      setReqErrors((e) => ({
        ...e,
        [t.id]: { text: toolsErrorText(err, `${VERB[action].doing} ${t.name} could not be started.`), retry: { label: `Try again: ${action} ${t.name}`, run: () => void act(t, action) } },
      }));
    } finally {
      release(ac);
      inFlight.current.delete(key);
      if (alive.current) setIn(setBusy, key, false);
    }
  };

  const cancel = async (t: ToolInfo, job: ToolJob) => {
    const key = `${job.jobId}:cancel`;
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setIn(setBusy, key, true);
    clearError(t.id);
    const doing = VERB[job.action].doing;
    const ac = controller();
    try {
      const j = await api.cancel(job.jobId, ac.signal);
      if (!alive.current) return;
      // The job stays running, with cancelRequested, until the media helper answers (stopped, or
      // finished first); the poll reads that answer and then the catalogue.
      putJob(j);
    } catch (err) {
      if (!alive.current) return;
      if (err instanceof ApiClientError && err.code === "NOT_FOUND") {
        // The job had ended (or the service restarted): nothing to stop; say what is installed now.
        setReqErrors((e) => ({ ...e, [t.id]: { text: "That job had already ended, so there was nothing to stop. The list shows what is installed now." } }));
        void load();
      } else {
        setReqErrors((e) => ({
          ...e,
          [t.id]: { text: toolsErrorText(err, `${doing} ${t.name} could not be stopped.`), retry: { label: `Try again: cancel ${doing.toLowerCase()} ${t.name}`, run: () => void cancel(t, job) } },
        }));
      }
    } finally {
      release(ac);
      inFlight.current.delete(key);
      if (alive.current) setIn(setBusy, key, false);
    }
  };

  // Only tools a feature uses (R158); one the app installed earlier stays listed so it can be removed.
  const listed = (tools ?? []).filter((t) => usedByApp(t.id) || t.managed);
  const groups = GROUPS.map((g) => ({ ...g, tools: listed.filter((t) => t.group === g.id) }));
  const others = listed.filter((t) => !GROUPS.some((g) => g.id === t.group));
  if (others.length) groups.push({ id: "documents", title: "Other tools", hint: "", tools: others });
  // "At the addresses listed" only when every tool that can be downloaded lists its hosts (N1).
  const allListed = listed.filter((t) => t.available || t.installed).every((t) => hostsOf(t).length > 0);

  const card = (t: ToolInfo) => {
    const hid = `${ids}-${t.id}`;
    const job = t.job;
    const running = job?.status === "running";
    const used = usedByApp(t.id);
    const size = speechSize(t.id);
    const hosts = hostsOf(t, { missingOnly: !t.installed });
    const systemOnly = t.installed && !t.managed && t.components.some((c) => c.source === "system" || c.source === "override");
    const reqError = reqErrors[t.id];
    const failed = job?.status === "failed" ? job : undefined;
    const actBusy = busy.has(`${t.id}:act`);
    const remaining = remainingOf(t);
    const hint = size ? (size === DEFAULT_SPEECH_MODEL ? `The app's default model. ${SPEECH_HINT[size] ?? ""}`.trim() : SPEECH_HINT[size]) : undefined;
    return (
      <section key={t.id} className="ao-card ao-tool" aria-labelledby={hid}>
        <h3
          id={hid}
          tabIndex={-1}
          ref={(el) => {
            if (el) headings.current.set(t.id, el);
            else headings.current.delete(t.id);
          }}
        >
          <UserText>{t.name}</UserText>
        </h3>
        <UserText as="p">{t.purpose}</UserText>
        {hint ? <p className="ao-hint">{hint}</p> : null}
        {!used ? <p className="ao-hint">No feature of the app uses it, so it is not offered any more. You can remove it.</p> : null}
        <p>
          Without it: <UserText>{t.without}</UserText>
        </p>
        {t.id === "ffmpeg" && !/proxy pending/i.test(t.without) ? <p>{FFMPEG_WITHOUT}</p> : null}
        {t.components.length > 1 ? (
          <div>
            <p>One choice; it includes:</p>
            <ul className="ao-tool__parts">
              {t.components.map((c) => (
                <li key={c.id}>
                  <UserText>{c.name}</UserText>
                  {c.version ? (
                    <span className="ao-hint">
                      {" "}
                      (<UserText>{c.version}</UserText>)
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="ao-tool__status">
          {t.installed ? (
            t.usable ? (
              <strong>Installed</strong>
            ) : (
              <strong>Installed, but it does not run on this computer</strong>
            )
          ) : t.available ? (
            <strong>Not installed</strong>
          ) : (
            <strong>Not available on this computer</strong>
          )}
        </p>
        {!t.installed && !t.available && t.unavailableReason ? <UserText as="p">{t.unavailableReason}</UserText> : null}
        {systemOnly ? <p className="ao-hint">Found on this computer (not the app's own copy), so the app uses it and leaves it alone.</p> : null}
        {t.installed && !t.usable && t.managed ? <p className="ao-hint">Remove it and install it again.</p> : null}
        <p className="ao-hint">
          {t.installed ? "Download size: " : remaining > 0 && remaining < t.downloadSize ? `Still to download (of ${formatSize(t.downloadSize, t.sizeApproximate)}): ` : "Download size: "}
          {formatSize(t.installed ? t.downloadSize : remaining || t.downloadSize, t.sizeApproximate)}
        </p>
        {t.available || t.installed ? (
          <UserText as="p" className="ao-hint">
            {`Downloads from: ${hosts.length > 0 ? describeHosts(hosts) : `${PUBLISHER_SERVERS}.`}`}
          </UserText>
        ) : null}
        {t.notice ? (
          <UserText as="p" className="ao-hint">
            {t.notice}
          </UserText>
        ) : null}

        {running && job ? (
          <div className="ao-tool__job">
            <label className="ao-tool__progress">
              <span>{job.cancelRequested ? "Stopping…" : `${VERB[job.action].doing}… ${Math.round(job.progress * 100)}%`}</span>
              <progress max={100} value={Math.round(Math.min(1, Math.max(0, job.progress)) * 100)} aria-label={`${VERB[job.action].doing} ${t.name}`} />
            </label>
            {/* A remove cannot be stopped part-way, and a stop asked for once is not asked again. */}
            {job.action !== "remove" && !job.cancelRequested ? (
              <button type="button" aria-label={`Cancel ${VERB[job.action].doing.toLowerCase()} ${t.name}`} disabled={busy.has(`${job.jobId}:cancel`)} onClick={() => void cancel(t, job)}>
                Cancel
              </button>
            ) : null}
          </div>
        ) : null}
        {job && job.status !== "running" && (job.status === "cancelled" || job.cancelRequested) ? (
          checking.has(t.id) ? (
            <p>Reading what is installed now…</p>
          ) : job.status === "cancelled" ? (
            <UserText as="p">{`Stopped. ${installedNow(t)}`}</UserText>
          ) : job.status === "done" ? (
            <UserText as="p">{`It finished before the stop took effect. ${installedNow(t)}`}</UserText>
          ) : null
        ) : null}
        {failed && failed.error?.code === "CANCEL_UNCONFIRMED" && !reqError ? (
          <div role="alert" className="ao-warning">
            <UserText as="p">{failed.error.message}</UserText>
            {checking.has(t.id) ? null : <UserText as="p">{`What is on this computer now: ${installedNow(t)}`}</UserText>}
          </div>
        ) : null}
        {failed && failed.cancelRequested && failed.error?.code !== "CANCEL_UNCONFIRMED" ? (
          // The media helper ended the job (it stopped, say) after a stop was asked for: the stop is
          // acknowledged, with what the catalogue shows; nothing is offered to start again (N2).
          checking.has(t.id) ? (
            <p>Reading what is installed now…</p>
          ) : (
            <UserText as="p">{`The stop was asked for, and the job ended without finishing. ${installedNow(t)}`}</UserText>
          )
        ) : null}
        {failed && !failed.cancelRequested && failed.error?.code !== "CANCEL_UNCONFIRMED" && !reqError ? (
          <div role="alert" className="ao-warning">
            <p>
              {VERB[failed.action].doing} did not finish. <UserText>{failed.error?.message ?? "Nothing was left half-installed."}</UserText>
            </p>
            <button type="button" aria-label={`Try again: ${failed.action} ${t.name}`} disabled={actBusy} onClick={(e) => e.detail < 2 && void act(t, failed.action)}>
              Try again
            </button>
          </div>
        ) : null}
        {reqError ? (
          <div role="alert" className="ao-warning">
            <UserText as="p">{reqError.text}</UserText>
            {reqError.retry ? (
              <button type="button" aria-label={reqError.retry.label} disabled={actBusy} onClick={(e) => e.detail < 2 && reqError.retry!.run()}>
                Try again
              </button>
            ) : null}
          </div>
        ) : null}

        {!running ? (
          <div className="ao-actions">
            {!t.installed && t.available && used ? (
              <button type="button" aria-label={`Install ${t.name}`} disabled={actBusy} onClick={(e) => e.detail < 2 && void act(t, "install")}>
                Install
              </button>
            ) : null}
            {t.installed && t.managed && used ? (
              <button type="button" aria-label={`Update ${t.name}`} disabled={actBusy} onClick={(e) => e.detail < 2 && void act(t, "update")}>
                {t.updateAvailable ? "Update (a newer version is available)" : "Update"}
              </button>
            ) : null}
            {/* Any part the app installed can be removed, also a part left by a stopped install. */}
            {t.managed ? (
              <button type="button" aria-label={`Remove ${t.name}`} disabled={actBusy} onClick={(e) => e.detail < 2 && void act(t, "remove")}>
                Remove
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    );
  };

  return (
    <main className="ao-screen ao-tools">
      <h1 ref={headingRef} tabIndex={-1}>
        Optional tools
      </h1>
      <p>The app does not include these tools, so that its own download stays small. Install only the ones you need; you can remove them again here.</p>
      <p>
        {/* The servers that host a tool are not always its publisher's (a speech model is hosted by a third party) (FR-291). */}
        Each download contacts only {allListed ? "the addresses listed with the tool" : "the servers that host the tool"} and sends nothing about your projects or about you. Each file is checked against its
        published checksum before it is used.
      </p>
      <p role="status" aria-label="Tool progress" className="ao-visually-hidden">
        {/* Keyed by count, so the same words said again are announced again. */}
        <span key={announcement.n}>
          {announcement.said.map((s, i) => (
            <Fragment key={i}>
              {i > 0 ? " " : null}
              {s.lead}
              <UserText>{s.name}</UserText>
              {s.tail}
            </Fragment>
          ))}
        </span>
      </p>
      <DownloadLocationSetting />
      {loadError ? (
        <div role="alert" className="ao-warning">
          <UserText as="p">{loadError}</UserText>
          {/* FR-756: pressed, the list is read again with the loading words meanwhile; focus goes to the heading. */}
          <TryAgain
            focusTo={headingRef}
            onPress={() => {
              setLoadError(null);
              void load();
            }}
          />
        </div>
      ) : null}
      {tools === null && !loadError ? <p className="ao-hint">Reading the list of tools…</p> : null}
      {groups
        .filter((g) => g.tools.length > 0)
        .map((g, i) => (
          // The label's id has no space in it (aria-labelledby is a list of ids): the group's place, not its title (R684).
          <section key={g.title} className="ao-tools__group" aria-labelledby={`${ids}-g-${i}`}>
            <h2 id={`${ids}-g-${i}`}>{g.title}</h2>
            {g.hint ? <p className="ao-hint">{g.hint}</p> : null}
            {g.tools.map(card)}
          </section>
        ))}
      {background ? <KeepAwake background={background} firstReadMs={firstReadMs} /> : null}
    </main>
  );
}
