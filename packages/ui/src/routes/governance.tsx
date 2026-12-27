/**
 * Task 36's routes (R113): governance, audit log, fieldwork, move library and missing files. App.tsx's
 * route table (R118) shows them on their paths; the project is in the query (`?project=<id>`), so
 * a link names it. Links and the project picker use the shared pushState navigation (navigation.tsx).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ApiClientError, STREAM_LISTEN_AGAIN_MS, STREAM_OPEN_TIMEOUT_MS, STREAM_QUIET_TIMEOUT_MS, type ApiClient } from "../api/client";
import { FIRST_READ_TIMEOUT_MS, isNoAnswerInTime, isUnreachable, readWithin } from "../api/firstRead";
import { backgroundApi, type BackgroundApi } from "../api/background";
import { governanceApi, type GovernanceApi, type ProjectSummary } from "../api/governance";
import { errorText, libraryApi, type CurrentLibrary, type LibraryState } from "../api/library";
import { namingLibrary } from "../api/oneLibrary";
import { libraryFolderOf } from "../api/sourceWait";
import { PageReads, usePageHost } from "../components/PageReads";
import { TryAgain } from "../components/TryAgain";
import { isolated } from "../components/UserText";
import { inAppLink, libraryHref, navigate, normalisePath, PATHS, type AppLocation } from "../navigation";
import { AuditLog } from "../screens/AuditLog";
import { Fieldwork } from "../screens/Fieldwork";
import { GovernanceSettings } from "../screens/GovernanceSettings";
import { MissingFiles } from "../screens/MissingFiles";
import { MoveLibrary } from "../screens/MoveLibrary";
import "../screens/GovernanceScreens.css";

export interface GovernanceRoute {
  path: string;
  label: string;
  needsProject: boolean;
  render(
    api: GovernanceApi,
    projectId: string,
    ctx: { oneLibrary: OneLibraryCtx; libraryIdentityPending?: boolean; requireIdentifiedProjects?: () => void; currentLibraryId?: () => string | null | undefined; libraryRefused?: () => Promise<boolean>; readOnlyReason?: string | undefined; encrypted?: boolean | undefined; privateCopies?: boolean | undefined; readOnlyLibrary?: boolean; firstReadMs?: number; background?: BackgroundApi; projectLocked?: boolean },
  ): ReactNode;
}

export const governanceRoutes: GovernanceRoute[] = [
  { path: PATHS.governance, label: "Governance", needsProject: true, render: (api, pid, ctx) => <GovernanceSettings key={pid} libraryIdentityPending={ctx.libraryIdentityPending} requireIdentifiedProjects={ctx.requireIdentifiedProjects} currentLibraryId={ctx.currentLibraryId} libraryRefused={ctx.libraryRefused} api={api} projectId={pid} readOnlyReason={ctx.readOnlyReason} encrypted={ctx.encrypted} privateCopies={ctx.privateCopies} background={ctx.background} projectLocked={ctx.projectLocked} {...(ctx.firstReadMs !== undefined ? { firstReadMs: ctx.firstReadMs } : {})} /> },
  { path: PATHS.audit, label: "Audit log", needsProject: true, render: (_api, pid, ctx) => <OneLibrary key={`${ctx.oneLibrary.turn}:${pid}`} {...ctx.oneLibrary}>{(api) => <AuditLog api={api} projectId={pid} {...(ctx.firstReadMs !== undefined ? { firstReadMs: ctx.firstReadMs } : {})} />}</OneLibrary> },
  { path: PATHS.fieldwork, label: "Fieldwork", needsProject: true, render: (_api, pid, ctx) => <OneLibrary key={`${ctx.oneLibrary.turn}:${pid}`} {...ctx.oneLibrary}>{(api) => <Fieldwork api={api} projectId={pid} encrypted={ctx.encrypted} readOnly={ctx.readOnlyLibrary === true} projectLocked={ctx.projectLocked} {...(ctx.firstReadMs !== undefined ? { firstReadMs: ctx.firstReadMs } : {})} />}</OneLibrary> },
  { path: PATHS.moveLibrary, label: "Move library", needsProject: false, render: (api) => <MoveLibrary api={api} /> },
  { path: PATHS.missingFiles, label: "Missing files", needsProject: false, render: (api) => <MissingFiles api={api} /> },
];

/** What the route gives each screen that names its library (FR-1198). */
interface OneLibraryCtx {
  client: ApiClient;
  /** The library the list of projects shown came from; undefined until a list has said one (an older service never does). */
  listFrom: string | undefined;
  /** Moves on each time the list comes from another library than the one before: the screen is then a fresh one. */
  turn: number;
  /** A request named `named` was refused because another library is open. */
  refused: (named: string) => void;
}

/**
 * FR-1198: one screen of Fieldwork or the Audit log, tied to the library whose list of projects it was opened from. Its
 * `api` names that library on every request, so the service refuses one made after another library was opened, before
 * anything of that library is read or written. The library is held for the screen's whole life: nothing until the list
 * has named one, then that one and never another (a list from another library moves the key, so the screen is a fresh
 * one), and a late request of a screen that has gone still names its own. A screen shown from the address before the
 * list answered sends its first reads unnamed and is not mounted anew when the list arrives. The `api` is made once for
 * the client: a new one would make the screen's first reads repeat.
 */
function OneLibrary({ client, listFrom, refused, children }: OneLibraryCtx & { children: (api: GovernanceApi) => ReactNode }) {
  const library = useRef<string | undefined>(undefined);
  // In the render, so that the screen's first reads (its effects run before this component's) already name it.
  if (library.current === undefined && typeof listFrom === "string") library.current = listFrom;
  const tell = useRef(refused);
  tell.current = refused;
  const api = useMemo(() => governanceApi(namingLibrary(client, { library: () => library.current, refused: (named) => tell.current(named) })), [client]);
  return <>{children(api)}</>;
}

export const isGovernancePath = (path: string): boolean => governanceRoutes.some((r) => r.path === normalisePath(path));

/** A link to one of these screens, for a project (when it needs one). */
export const governanceHref = (path: string, projectId?: string): string => (projectId ? `${path}?project=${encodeURIComponent(projectId)}` : path);

/** R641 D1: the pause before the event stream, lost or not opened in time, is opened again. */
const LISTEN_AGAIN_MS = STREAM_LISTEN_AGAIN_MS;

/**
 * `firstReadMs` (FR-756, R579): how long the list of projects, and each screen's own first reads, are waited for before
 * the read is given up (smaller in tests). `streamOpenMs` (R641 D1, R597): how long the event stream is waited for to
 * open before it is given up and, after a pause, opened afresh; `streamQuietMs` (R641 D2): how long an open stream may
 * deliver nothing (not even the service's keep-alive) before it is given up and opened afresh the same way.
 */
export function GovernanceRoutes({ client, loc, firstReadMs = FIRST_READ_TIMEOUT_MS, streamOpenMs = STREAM_OPEN_TIMEOUT_MS, streamQuietMs = STREAM_QUIET_TIMEOUT_MS }: { client: ApiClient; loc: AppLocation; firstReadMs?: number; streamOpenMs?: number; streamQuietMs?: number }) {
  const api = useMemo(() => governanceApi(client), [client]);
  const background = useMemo(() => backgroundApi(client), [client]);
  const path = normalisePath(loc.pathname);
  const asked = new URLSearchParams(loc.search).get("project") ?? "";
  const id = useId();
  // Undefined on the opening read (the URL may already name a project). Null after losing the
  // library: no project, even one with the same id, inherits the previous form or its approvals.
  const [projects, setProjects] = useState<ProjectSummary[] | null>();
  // FR-1198: the library the list last taken came from (as its answer said), and how often that has become another one.
  const [listOf, setListOf] = useState<{ from: string | undefined; turn: number }>({ from: undefined, turn: 0 });
  /** The same library, and the page shown, as of the last render: read when a refusal arrives. */
  const shown = useRef<{ listFrom: string | undefined; path: string; listed: boolean }>({ listFrom: undefined, path: "", listed: false });
  // The last explicit identity, null while closed, undefined before the service identifies it.
  const libraryId = useRef<string | null | undefined>(undefined);
  const [libraryIdentityPending, setLibraryIdentityPending] = useState(true);
  const [listError, setListError] = useState<string | undefined>();
  /** FR-756: the list's last read got no answer (or none in time): "Try again" is offered; `listTry` moves on with it. */
  const [listUnreachable, setListUnreachable] = useState(false);
  const [listTry, setListTry] = useState(0);
  /** The list's read is in the air (it may never settle). */
  const listOut = useRef(false);
  const pickerRef = useRef<HTMLSelectElement>(null);
  // R463 M4: Fieldwork asks too, so that it does not offer a detach the library would refuse.
  const onGovernance = path === PATHS.governance || path === PATHS.fieldwork;
  // On the Governance form, each change of the library's state (a project locked or unlocked in
  // another window, the library turning read-only) is followed while the form is open, so the reason
  // the rules cannot be changed follows it (FR-389). The stream opens with the state as it is, which
  // the opening reads already hold: it reads nothing more. Each later one reads the projects once
  // and takes the library's mode from the event itself (R468).
  const [stateSeq, setStateSeq] = useState(0);
  // A picker read before the library identified itself can name a different project with
  // the same id. Only services returning approval proof need this extra opening read.
  const needsIdentifiedProjects = useRef(false);
  const identifiedList = useRef(false);
  const requireIdentifiedProjects = useCallback(() => {
    needsIdentifiedProjects.current = true;
    if (libraryId.current && !identifiedList.current) setStateSeq((n) => n + 1);
  }, []);
  const [libraryMode, setLibraryMode] = useState<string | undefined>();
  /** Set once an event has said the mode: the opening read's answer, if later, is then older. */
  const modeFromEvent = useRef(false);
  /** The Governance form names the library of its rules reads through this, at the moment of each read. */
  const currentLibraryId = useCallback(() => libraryId.current, []);
  /** The read of the libraries in the air (the opening one or a recovery): a recovery never overlaps another. */
  const librariesOut = useRef<Promise<unknown> | null>(null);
  /** Moves whenever the stream, a recovery or leaving these pages changes the identity: an older recovery answer is dropped. */
  const identityEpoch = useRef(0);
  /** The recovery waiting or in the air, with the identity held when the refusal came, and how it ended (FR-919). */
  const recovery = useRef<{ held: string | null | undefined; epoch: number; unchanged: Promise<boolean> } | null>(null);
  /** Aborted when the page leaves these pages: a recovery read in the air is given up. */
  const leave = useRef<AbortController | null>(null);
  // R641 D1: a stream that is lost, or not opened within `streamOpenMs`, is opened again after a pause. On a reopened
  // stream the state it opens with counts as a change (one may have been missed meanwhile): the projects are read again.
  useEffect(() => {
    if (!onGovernance) return;
    const ac = new AbortController();
    void (async () => {
      let opened = false;
      while (!ac.signal.aborted) {
        let first = !opened;
        try {
          for await (const e of client.events({ signal: ac.signal, openWithinMs: streamOpenMs, quietWithinMs: streamQuietMs })) {
            // FR-795 (second fix round, point 1): `projectsLocked` is a lock (the keys kept while the library's folder was
            // gone are wiped). The projects cannot be read while it is gone, so the frame itself marks every encrypted
            // project locked; the screens then follow it as for any lock (Fieldwork forgets what identifies, R773 I3).
            if (e.type !== "library.state" && e.type !== "source.wait") continue;
            const locked = libraryFolderOf((e.data as { libraryFolder?: unknown } | null)?.libraryFolder)?.projectsLocked;
            const state = e.type === "library.state" ? (e.data as LibraryState | null) : null;
            const changed = typeof state?.libraryId === "string" && libraryId.current !== undefined && libraryId.current !== state.libraryId;
            // FR-1198: on Fieldwork, a list that is shown and already came from the library this state names (a refusal or
            // a reread brought it before the stream said so) has made the screen that library's fresh one: the identity is
            // taken, and nothing is reset a second time (what was typed since stays). Fieldwork only: the Governance form
            // is not made anew by a list, so there every change of identity resets as before.
            const already = changed && shown.current.path === PATHS.fieldwork && shown.current.listed && shown.current.listFrom === state.libraryId;
            const reset = state?.open === false || (changed && !already);
            const apply = () => {
              if (reset) {
                setLibraryIdentityPending(true);
                setProjects(null);
              } else if (locked) {
                setProjects((list) => list && list.map((p) => (p.encrypted && p.unlocked !== false ? { ...p, unlocked: false } : p)));
              }
              if (e.type !== "library.state") return;
              opened = true;
              const wasClosed = libraryId.current === null;
              const firstIdentity = libraryId.current === undefined && !!state?.libraryId;
              const before = libraryId.current;
              if (state?.open === false) libraryId.current = null;
              else if (typeof state?.libraryId === "string") libraryId.current = state.libraryId;
              else if (wasClosed && state?.open === true) libraryId.current = undefined;
              if (libraryId.current !== before) identityEpoch.current++;
              if (typeof state?.mode === "string") {
                modeFromEvent.current = true;
                setLibraryMode(state.mode);
              }
              if (!first || reset || wasClosed || (firstIdentity && needsIdentifiedProjects.current)) setStateSeq((n) => n + 1);
              first = false;
            };
            // Deliver loss of access to the form before a following frame can undo it in
            // the same React batch. Its access effect keeps unrelated edits on mode changes.
            if (reset || locked || state?.mode === "read-only") flushSync(apply);
            else apply();
          }
        } catch {
          // Lost, or not opened in time: opened again below. Meanwhile the reason stays as last known; the service still
          // refuses a change it may not make.
        }
        if (ac.signal.aborted) return;
        await new Promise<void>((r) => {
          const stop = () => (clearTimeout(t), r());
          // The pause's listener goes when its timer fires, so a long outage leaves none behind (review M4).
          const t = setTimeout(() => {
            ac.signal.removeEventListener("abort", stop);
            r();
          }, LISTEN_AGAIN_MS);
          ac.signal.addEventListener("abort", stop, { once: true });
        });
      }
    })();
    return () => ac.abort();
  }, [client, onGovernance, streamOpenMs, streamQuietMs]);
  useEffect(() => {
    let live = true;
    const ac = new AbortController();
    const listLibrary = libraryId.current;
    identifiedList.current = !!listLibrary;
    listOut.current = true;
    // FR-756: a read that never settles is given up after `firstReadMs` (its request cancelled).
    readWithin((signal) => api.projects({ signal }), firstReadMs, ac.signal).then(
      (r) => {
        if (!live) return;
        listOut.current = false;
        if (libraryId.current === null) return;
        if (listLibrary && listLibrary !== libraryId.current) return;
        setProjects(r.projects);
        // FR-1198: in the same step, whose list it is. An answer that names none (an older service) leaves it as it is.
        const from = r.libraryId;
        if (typeof from === "string") setListOf((was) => (was.from === from ? was : { from, turn: was.from === undefined ? was.turn : was.turn + 1 }));
        setLibraryIdentityPending(!listLibrary);
        setListError(undefined);
        setListUnreachable(false);
      },
      (err: unknown) => {
        if (!live) return;
        listOut.current = false;
        setListUnreachable(isUnreachable(err));
        if (err instanceof ApiClientError && err.code === "LIBRARY_CLOSED") {
          libraryId.current = null;
          setLibraryIdentityPending(true);
          setProjects(null);
        }
        // Other failures: nothing is known of the projects, so the one named in the address is still
        // shown, never "not in this library" (R605 M1, R601 b): the list stays as it was (unread, or as last read).
        // Given up: its sentence alone, not run together with "could not be reached" (R586 M5).
        setListError(isNoAnswerInTime(err) ? (err as Error).message : errorText(err, "The projects could not be read."));
      },
    );
    return () => {
      live = false;
      listOut.current = false;
      ac.abort();
    };
  }, [api, stateSeq, firstReadMs, listTry]);
  // R605 I2: the list and the screen's own first reads are one page: one sentence and one "Try again" for them all.
  const { page, sentence: pageSentence, screenSays, retryAll, tryAgainRef } = usePageHost({
    sentence: listError && listUnreachable ? listError : undefined,
    out: () => listOut.current,
    retry: () => {
      setListError(undefined);
      setListUnreachable(false);
      setListTry((n) => n + 1);
    },
  });
  // Read the identity together with the opening mode in case the first event already names
  // a different library. The Governance form says why its
  // rules cannot be changed instead of letting a change be refused on save. Unknown: not said (the
  // service refuses a change it may not make either way).
  useEffect(() => {
    if (!onGovernance) {
      libraryId.current = undefined;
      identifiedList.current = false;
      needsIdentifiedProjects.current = false;
      setLibraryIdentityPending(true);
      return;
    }
    let live = true;
    const ac = new AbortController();
    leave.current = ac;
    modeFromEvent.current = false;
    const read = libraryApi(client).libraries.list();
    librariesOut.current = read;
    const done = () => {
      if (librariesOut.current === read) librariesOut.current = null;
    };
    read.then(done, done);
    read.then(
      ({ current }) => {
        if (!live) return;
        if (libraryId.current === undefined && current?.libraryId) {
          libraryId.current = current.libraryId;
          if (needsIdentifiedProjects.current) setStateSeq((n) => n + 1);
        }
        if (!modeFromEvent.current) setLibraryMode(current?.mode);
      },
      () => live && !modeFromEvent.current && setLibraryMode(undefined),
    );
    return () => {
      live = false;
      ac.abort();
      recovery.current = null;
      identityEpoch.current++;
    };
  }, [client, onGovernance]);

  /**
   * The service refused a rules read or save, a destruction (FR-839) or another request of the Governance page
   * (FR-1013: the time zone, the approval documents, a backup, the certificates, the automatic transcription switch)
   * because another library is open (LIBRARY_CLOSED): one read of the libraries finds out which, and its answer is
   * applied as a library.state event would be. Never two reads in the air, never a retry: a refusal while one is
   * waiting or out is answered by it, unless the identity has moved since that one began (a change the stream
   * reported): its answer would be dropped, so the refusal gets a recovery of its own, for the identity held now, which
   * still waits for the read out (FR-919 review M1). The one replaced is no longer `recovery.current`: it makes no read
   * if still waiting, its answer is dropped, and its promise says false. The screen tells the route only when the
   * refusal names another library (`reason: "other-library"`), which an older service never sends (R468 M1).
   *
   * FR-919 (the owner's decision, R1096): the promise, the same for every refusal the read answers, says once the read has
   * ended whether it left the library as it was: true when it found the library held open again, or failed; false when
   * it found another library or none, when the identity moved meanwhile (a change the stream reported), when a newer
   * recovery replaced it and when the page was left. On true the screen may offer "Try again" again.
   */
  const libraryRefused = useCallback((): Promise<boolean> => {
    if (recovery.current && recovery.current.epoch === identityEpoch.current) return recovery.current.unchanged;
    let end!: (unchanged: boolean) => void;
    const mine = { held: libraryId.current, epoch: identityEpoch.current, unchanged: new Promise<boolean>((resolve) => (end = resolve)) };
    recovery.current = mine;
    /** Applies the read's answer; true when it leaves the library as it was. */
    const adopt = (current: CurrentLibrary | undefined): boolean => {
      if (!current) {
        // No library open: as a closed library.
        identityEpoch.current++;
        libraryId.current = null;
        setLibraryIdentityPending(true);
        setProjects(null);
        setStateSeq((n) => n + 1);
        return false;
      }
      if (current.libraryId === mine.held && mine.held === libraryId.current) return true;
      // Another library, or none was held: the path of a library change.
      identityEpoch.current++;
      libraryId.current = current.libraryId;
      modeFromEvent.current = true;
      setLibraryMode(current.mode);
      setLibraryIdentityPending(true);
      setProjects(null);
      setStateSeq((n) => n + 1);
      return false;
    };
    const run = () => {
      if (recovery.current !== mine) return end(false);
      const signal = leave.current?.signal;
      const read = readWithin((s) => libraryApi(client).libraries.list({ signal: s }), firstReadMs, signal);
      librariesOut.current = read;
      /** Still this recovery's: the page was not left, no newer recovery replaced it and the identity did not move while the read was out. */
      const ours = () => recovery.current === mine && identityEpoch.current === mine.epoch;
      const done = (unchanged: boolean) => {
        if (librariesOut.current === read) librariesOut.current = null;
        if (recovery.current === mine) recovery.current = null;
        end(unchanged);
      };
      read.then(
        ({ current }) => done(ours() && adopt(current)),
        () => done(ours()),
      );
    };
    // The read out may be a replaced recovery's: its own handlers, attached to it first, end it (`librariesOut` cleared)
    // before this one's read leaves.
    const out = librariesOut.current;
    if (out) out.then(run, run);
    else run();
    return mine.unchanged;
  }, [client, firstReadMs]);

  shown.current = { listFrom: listOf.from, path, listed: !!projects };
  /**
   * FR-1198: the service refused a request of Fieldwork or the Audit log that named `named`, because another library is
   * open. When that is the library whose list is still shown, and one of those two pages is the one shown, the page
   * takes the path of a library change it has seen: the screen goes at once (no project is chosen while the list is
   * null) and the list is read again, from the library open now. It needs no read of the libraries and no event stream,
   * so it works on the Audit log too. Each further refusal of that library starts the list's read afresh (the one out
   * is given up), until a list from another library is taken. A refusal that comes after the list is another
   * library's, or after the page was changed to another, changes nothing.
   */
  const otherLibraryRefused = useCallback((named: string) => {
    if (shown.current.listFrom !== named || (shown.current.path !== PATHS.fieldwork && shown.current.path !== PATHS.audit)) return;
    setProjects(null);
    setStateSeq((n) => n + 1);
  }, []);
  const oneLibrary: OneLibraryCtx = { client, listFrom: listOf.from, turn: listOf.turn, refused: otherLibraryRefused };

  const list = projects ?? [];
  // The project named in the address when it is one of the library's. A name that is not selects
  // none (never another project's screen, 41b2 M1); no name selects the first.
  const unknown = !!asked && !!projects && !list.some((p) => p.id === asked);
  const projectId = projects === null || unknown ? "" : asked || list[0]?.id || "";
  const route = governanceRoutes.find((r) => r.path === path);
  const project = list.find((p) => p.id === projectId);
  /** FR-163: an encrypted project not unlocked: marked in the picker, and each screen of it offers to unlock it in the library. */
  const isLocked = (p: ProjectSummary | undefined) => !!p?.encrypted && p.unlocked === false;
  const readOnlyReason =
    libraryMode === "read-only"
      ? "This library is open read-only here, so its rules cannot be changed."
      : isLocked(project)
        ? "This project is locked, so its rules cannot be changed until it is unlocked."
        : undefined;
  return (
    <div>
      <nav className="ao-nav" aria-label="Governance and library">
        {governanceRoutes.map((r) => {
          const href = governanceHref(r.path, projectId || undefined);
          return (
            <a key={r.path} href={href} onClick={inAppLink} aria-current={r.path === path ? "page" : undefined}>
              {r.label}
            </a>
          );
        })}
        <label htmlFor={`${id}-project`}>Project</label>
        <select ref={pickerRef} id={`${id}-project`} value={projectId} onChange={(e) => e.target.value && navigate(governanceHref(path, e.target.value))}>
          {!projectId && <option value="">Choose a project</option>}
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {isLocked(p) ? `${isolated(p.name)} (locked)` : isolated(p.name)}
            </option>
          ))}
        </select>
      </nav>
      {/* R617 N2: where the screen's alert already says the page's sentence, the list's no-answer is said by it. */}
      {(pageSentence ?? (screenSays ? undefined : listError)) && (
        <p role="alert" className="ao-screen ao-error">
          {pageSentence ?? listError}
        </p>
      )}
      {pageSentence !== undefined && (
        <div className="ao-screen">
          {/* R641 C2: focus on the screen's "Try again" when this sentence took over comes here (`tryAgainRef`). */}
          <TryAgain focusTo={pickerRef} onPress={retryAll} buttonRef={tryAgainRef} />
        </div>
      )}
      {unknown && (
        <p role="alert" className="ao-screen ao-error">
          The project named in the address is not in this library. Choose a project from the list.
        </p>
      )}
      {route?.needsProject && isLocked(project) && (
        <p className="ao-screen ao-warning">
          This project is locked.{" "}
          <a href={libraryHref(projectId)} onClick={inAppLink}>
            Unlock it in the library
          </a>{" "}
          to see and change everything in it here.
        </p>
      )}
      <PageReads value={page}>
        {route ? route.needsProject && !projectId ? <p className="ao-screen">Choose a project first.</p> : route.render(api, projectId, { oneLibrary, libraryIdentityPending, requireIdentifiedProjects, currentLibraryId, libraryRefused, readOnlyReason, encrypted: project?.encrypted, privateCopies: project?.privateCopies, readOnlyLibrary: libraryMode === "read-only", firstReadMs, background, projectLocked: isLocked(project) }) : null}
      </PageReads>
    </div>
  );
}
