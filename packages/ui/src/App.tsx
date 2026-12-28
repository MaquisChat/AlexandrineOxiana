/**
 * The app shell and its one router (R118). Navigation is pushState-based (navigation.tsx; never
 * hash routing) and this file owns the single route table: the library screens (Task 33), the bulk
 * import wizard and its review queue (Task 35), governance, audit log, fieldwork, move library and
 * missing files (Task 36) and the settings (appearance, and the researcher's name on this device). Every screen other than
 * the library shows a "Back to library" link. Without a service connection only the appearance
 * settings can be shown.
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { SCHEDULED_CHECK_FAILED_WARNING, WEB_PAGE_BASIS_BORROWED_WARNING } from "@ao/shared";
import { createClient, type ApiClient } from "./api/client";
import { FIRST_READ_TIMEOUT_MS, readWithin } from "./api/firstRead";
import { libraryApi, type LibraryState, type ProjectSummary } from "./api/library";
import { mayBeEncrypted, withProjectKinds } from "./api/projectKinds";
import { SourceWaitNotice } from "./components/SourceWaitNotice";
import { bannersFor, StatusBanner, type BannerVariant } from "./components/StatusBanner";
import { BackToLibrary, normalisePath, PATHS, projectInQuery, useDropGuard, useLocation, type AppLocation } from "./navigation";
import { GovernanceRoutes, isGovernancePath } from "./routes/governance";
import { importRoute, isImportPath } from "./routes/import";
import { isLibraryPath, LibraryRoutes } from "./routes/library";
import { isReaderPath, ReaderRoute } from "./routes/reader";
import { isTranscriptPath, TranscriptRoute } from "./routes/transcript";
import { About } from "./screens/About";
import { AppearanceSettingsScreen } from "./screens/AppearanceSettings";
import { CaptureRoute } from "./screens/Capture";
import { LibraryLink, READER_STATES, ReaderStateView } from "./screens/Reader";
import { ExtensionPairingRoute } from "./screens/ExtensionPairing";
import { FindAcquire } from "./screens/FindAcquire";
import { ToolsSetupRoute } from "./screens/ToolsSetup";
import { WatchedFoldersRoute } from "./screens/WatchedFolders";
import { ZoteroSync } from "./screens/ZoteroSync";
import { ResearcherNameSetting } from "./screens/ResearcherName";
import { SearchSources } from "./screens/SearchSources";
import { onAMac, YourLibrary } from "./screens/YourLibrary";
import type { ServiceConnection } from "./serviceConnection";
import { AppearanceProvider } from "./theme/AppearanceProvider";

export type { ServiceConnection } from "./serviceConnection";

export interface AppRoute {
  /** Which paths (normalised, without query) this route shows. */
  matches(path: string): boolean;
  render(loc: AppLocation, client: ApiClient, port?: number): ReactElement | null;
  /** Shows the "Back to library" link above the screen. */
  back: boolean;
}

/** The route table: first match wins. */
export const ROUTES: readonly AppRoute[] = [
  { matches: isLibraryPath, render: (loc, client) => <LibraryRoutes client={client} loc={loc} />, back: false },
  { matches: isImportPath, render: (loc, client) => importRoute(loc, client), back: true },
  { matches: isGovernancePath, render: (loc, client) => <GovernanceRoutes client={client} loc={loc} />, back: true },
  { matches: isTranscriptPath, render: (loc, client) => <TranscriptRoute client={client} loc={loc} />, back: true },
  { matches: isReaderPath, render: (loc, client) => <ReaderRoute client={client} loc={loc} />, back: true },
  { matches: (p) => p === PATHS.capture, render: (loc, client) => <CaptureRoute client={client} loc={loc} />, back: true },
  { matches: (p) => p === PATHS.find, render: (loc, client) => <FindAcquire client={client} loc={loc} />, back: true },
  { matches: (p) => p === PATHS.extension, render: (_loc, client, port) => <ExtensionPairingRoute client={client} port={port} />, back: true },
  { matches: (p) => p === PATHS.tools, render: (loc, client) => <ToolsSetupRoute client={client} loc={loc} />, back: true },
  { matches: (p) => p === PATHS.watchedFolders, render: (loc, client) => <WatchedFoldersRoute client={client} loc={loc} />, back: true },
  { matches: (p) => p === PATHS.zotero, render: (_loc, client) => <ZoteroSync client={client} />, back: true },
  { matches: (p) => p === PATHS.searchSources, render: (loc, client) => <SearchSources client={client} loc={loc} />, back: true },
  { matches: (p) => p === PATHS.yourLibrary, render: (_loc, client) => <YourLibrary client={client} />, back: true },
  { matches: (p) => p === PATHS.about, render: () => <About />, back: true },
  {
    matches: (p) => p === PATHS.appearance,
    render: (_loc, client) => (
      <>
        <AppearanceSettingsScreen />
        <ResearcherNameSetting client={client} />
      </>
    ),
    back: true,
  },
];

function NotFound() {
  return (
    <main className="ao-page" aria-labelledby="ao-not-found">
      <h1 id="ao-not-found">Page not found</h1>
      <p>There is no screen at this address.</p>
    </main>
  );
}

/**
 * FR-795 (third fix round, R802): the screens that cannot follow `projectsLocked` themselves (they cannot ask whether
 * their project is encrypted while the folder is gone). The others follow it on their own.
 */
const GATED: readonly string[] = [PATHS.transcript, PATHS.reviewQueue, PATHS.importWizard, PATHS.audit, PATHS.capture];
/** Each one's own main heading, without anything of the project: the locked view's h1, as "Reader" is the Reader's (Minor 5). */
const GATED_HEADING: Record<string, string> = {
  [PATHS.transcript]: "Transcript",
  [PATHS.reviewQueue]: "Review queue",
  [PATHS.importWizard]: "Bulk import",
  [PATHS.audit]: "Audit log",
  [PATHS.capture]: "Capture",
};

export function routeFor(loc: AppLocation, client: ApiClient, port?: number): ReactElement {
  const route = ROUTES.find((r) => r.matches(normalisePath(loc.pathname)));
  const screen = route?.render(loc, client, port) ?? <NotFound />;
  return <Shell client={client} loc={loc} back={route?.back !== false} screen={screen} />;
}

const GLOBAL_WARNINGS = [SCHEDULED_CHECK_FAILED_WARNING, WEB_PAGE_BASIS_BORROWED_WARNING];
type ProjectWarnings = Record<string, string[]>;

/** On screens without the Library banner area, resolve the names for the warnings the stream currently reports. */
function ProjectWarningBanners({ client, warnings, onNameReadFailed }: {
  client: ApiClient;
  warnings: ProjectWarnings;
  onNameReadFailed: (warnings: ProjectWarnings) => void;
}) {
  const [result, setResult] = useState<{ warnings: ProjectWarnings; banners: BannerVariant[] }>();
  useEffect(() => {
    const ac = new AbortController();
    const show = (projects: ProjectSummary[]) => {
      if (ac.signal.aborted) return;
      const byId = new Map(projects.map(p => [p.id, p]));
      const visible = Object.keys(warnings).filter(id => {
        const project = byId.get(id);
        return !project?.encrypted || project.unlocked;
      });
      const projectWarnings = Object.fromEntries(visible.map(id => [id, warnings[id]!]));
      const projectNames = Object.fromEntries(projects.filter(p => visible.includes(p.id)).map(p => [p.id, p.name]));
      setResult({ warnings, banners: bannersFor({ projectWarnings }, { projectNames, accessibleProjects: projects }) });
    };
    const { projects } = libraryApi(client);
    void readWithin(signal => projects.list({ signal }), FIRST_READ_TIMEOUT_MS, ac.signal)
      .then(({ projects }) => show(projects), () => {
        if (ac.signal.aborted) return;
        show([]);
        onNameReadFailed(warnings);
      });
    return () => ac.abort();
  }, [client, warnings, onNameReadFailed]);
  return result?.warnings === warnings && result.banners.map((variant, i) => <StatusBanner key={i} variant={variant} />);
}

function Shell({ client, loc, back, screen }: { client: ApiClient; loc: AppLocation; back: boolean; screen: ReactElement }) {
  const [projectsLocked, setProjectsLocked] = useState(false);
  const [globalWarnings, setGlobalWarnings] = useState<{ client: ApiClient; key: string; warnings: ProjectWarnings; retryNames?: true }>();
  const retryNamesOnNextFrame = useCallback((warnings: ProjectWarnings) => {
    setGlobalWarnings(before => before?.warnings === warnings ? { ...before, retryNames: true } : before);
  }, []);
  const noteGlobalWarnings = useCallback((state: LibraryState | undefined) => {
    const warnings: ProjectWarnings = {};
    if (state?.open && state.libraryId) {
      for (const id of Object.keys(state.projectWarnings ?? {}).sort()) {
        const kinds = state.projectWarnings?.[id];
        const visible = GLOBAL_WARNINGS.filter(kind => Array.isArray(kinds) && kinds.includes(kind));
        if (visible.length) warnings[id] = visible;
      }
    }
    // Changing just the kind of a warning (e.g. a Governance save) must also invalidate a pending list read.
    const key = JSON.stringify([state?.libraryId, warnings]);
    setGlobalWarnings(before => {
      if (!Object.keys(warnings).length) return undefined;
      if (before?.client === client && before.key === key && !before.retryNames) return before;
      return { client, key, warnings };
    });
  }, [client]);
  const projectId = projectInQuery(loc.search);
  const path = normalisePath(loc.pathname);
  // While the notice says `projectsLocked`, one of the five screens of a project that is encrypted, or whose kind the
  // page never learned, is replaced (unmounted) by the Reader's "locked" view; it is mounted afresh when that ends. A lost
  // or refused notice stream ends it too (accepted, R802): the screens then mount afresh and every read is refused while
  // the folder is gone, so nothing decrypted can come back. The Import wizard's and the Review queue's own pickers change
  // the project without changing the address, so there the address's project is never taken as known (ruling 1).
  const inPlacePicker = path === PATHS.importWizard || path === PATHS.reviewQueue;
  const shut = projectsLocked && GATED.includes(path) && mayBeEncrypted(client, inPlacePicker ? undefined : projectId);
  return (
    <>
      {/* FR-783 (R735): saving waits on a file that has not answered: said at the top of every screen, above "Back to library". */}
      <SourceWaitNotice client={client} loc={loc} onProjectsLocked={setProjectsLocked} onLibraryState={noteGlobalWarnings} />
      {!isLibraryPath(path) && globalWarnings?.client === client && (
        <ProjectWarningBanners client={client} warnings={globalWarnings.warnings} onNameReadFailed={retryNamesOnNextFrame} />
      )}
      {back && <BackToLibrary projectId={projectId} />}
      {shut ? (
        <main className="ao-page" aria-labelledby="ao-gate-title">
          <h1 id="ao-gate-title">{GATED_HEADING[path]}</h1>
          <ReaderStateView heading={READER_STATES.locked.heading} sentence={READER_STATES.locked.sentence} focus>
            <LibraryLink {...(projectId ? { projectId } : {})} />
          </ReaderStateView>
        </main>
      ) : (
        screen
      )}
    </>
  );
}

/** The service's port, for the one screen that shows it (the token and address stay in the client). */
const servicePort = (s?: ServiceConnection): number | undefined => {
  const n = s ? Number(new URL(s.baseUrl).port) : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export function App({ service }: { service?: ServiceConnection }) {
  // FR-1071: on a Mac the plain requests go by XMLHttpRequest (the Mac's web view gives up a silent `fetch` after a minute).
  const client: ApiClient | undefined = useMemo(() => (service ? withProjectKinds(createClient(service.baseUrl, service.token, onAMac() ? { plainByXhr: true } : {})) : undefined), [service]);
  const loc = useLocation();
  useDropGuard();
  return (
    <AppearanceProvider {...(client ? { client } : {})}>
      {client ? routeFor(loc, client, servicePort(service)) : <AppearanceSettingsScreen />}
    </AppearanceProvider>
  );
}
