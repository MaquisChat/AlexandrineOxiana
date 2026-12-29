/**
 * The PDF reader's route (Task R7): `/reader?project=<id>&source=<id>[&asset=<id>][&annotation=<id>]`.
 * App.tsx's route table (R118) shows it; the way in is ReaderLink (components/ReaderLink.tsx) in a
 * source's details. Only ids are ever in the address (never a word searched for, never a token).
 *
 * The route reads the source (its PDFs, its title, its availability) and the library's mode
 * (read-only or not), then opens the PDF named in the address, or the source's first one; with
 * several PDFs it offers a "File" choice by file name, which moves the address to that file.
 *
 * A9 (Ruling R203): while the reader is shown it listens to the service's state event (`library.state`,
 * the one the library screen uses). The library closed, or another one opened, ends the reader at
 * once; any other state makes it ask once (GET /projects; coalesced while a question is out)
 * whether its own project is still unlocked, since the event names no project, and a locked
 * project ends the reader at once. Ending unmounts the screen: the handle is destroyed, every canvas
 * and text layer goes with the pages (emptied, then removed), and the screen says why, with a link
 * to the library. The library's mode is followed too (read-only from then on). A lost stream is
 * listened to again after a pause; losing it ends nothing (a range refused still would).
 *
 * Task R12: the words of a library search are taken ONCE from the in-memory hand-over
 * (`takePendingFind`, never from the address) and given to the screen as `findWords`; they are held
 * here only in state, and dropped when the screen hands them back (`onFindDone`), when another file
 * is chosen by hand, when the reader ends or fails, and with the route. With several PDFs and no file
 * named in the address, the file that opens is the one holding the first matching annotation (or the
 * annotation the address names): the source's annotations are asked for once (the service lists a
 * whole source, not a file), matched file by file in the File choice's order with R1's
 * `matchAnnotations`, and the screen says "Looking for the words…" meanwhile; a question that fails or
 * is not answered opens the first file and still hands the words over. With one PDF nothing is asked
 * here: the screen matches the words itself once it has drawn (A4).
 */
import { matchAnnotations } from "@ao/core/annotations/match";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiClientError, STREAM_LISTEN_AGAIN_MS, STREAM_OPEN_TIMEOUT_MS, STREAM_QUIET_TIMEOUT_MS, type ApiClient } from "../api/client";
import { allOrCancel, FIRST_READ_TIMEOUT_MS, isNoAnswerInTime, readWithin } from "../api/firstRead";
import { libraryApi, type Asset, type LibraryState, type ProjectSummary, type SourceAvailability } from "../api/library";
import { libraryFolderOf } from "../api/sourceWait";
import { namingLibrary } from "../api/oneLibrary";
import { readerApi, type AnnotationRecord } from "../api/reader";
import { isReadablePdf } from "../components/ReaderLink";
import { UserText } from "../components/UserText";
import { takeFindDropped, takePendingFind } from "../reader/readerHandoff";
import { navigate, normalisePath, PATHS, type AppLocation } from "../navigation";
import { FIND_NOT_CARRIED, LibraryLink, offerFor, READER_STATES, ReaderScreen, ReaderStateView, type ReaderStateKind } from "../screens/Reader";

export const isReaderPath = (path: string): boolean => normalisePath(path) === PATHS.reader;

/** The reader's address for a source (and a file of it, and an annotation on it): ids only. */
export function readerHref(projectId: string, sourceId: string, opts: { assetId?: string; annotationId?: string } = {}): string {
  const q = new URLSearchParams({ project: projectId, source: sourceId });
  if (opts.assetId) q.set("asset", opts.assetId);
  if (opts.annotationId) q.set("annotation", opts.annotationId);
  return `${PATHS.reader}?${q.toString()}`;
}

/** A PDF of the source as the File choice lists it. */
interface ReaderFile {
  id: string;
  name: string;
  /** R480 e: the service could not find this linked file now (`linked.missing`); absent when there or not said. */
  missing?: true;
}

/** R480 e: whether the service said this file is a linked one it cannot find now (no path is read from it). */
const missingNow = (a: Asset): boolean => {
  const l = a.linked as { missing?: unknown } | undefined;
  return typeof l === "object" && l !== null && l.missing === true;
};

type Loaded =
  | { kind: "loading" }
  | { kind: "failed"; state: ReaderStateKind | "no-source" }
  | { kind: "ready"; title: string; files: ReaderFile[]; availability?: SourceAvailability; readOnly: boolean; libraryId?: string; /** FR-1209: the address (project and source) this was loaded for. */ loadedFor: string };

/** Why the reader was ended while it was shown (A9). */
type Ended = "locked" | "closed" | "gone";

const CLOSED = { heading: "Library closed", sentence: "The library this source belongs to is no longer open, so its files cannot be shown." };
const GONE = { heading: "Project not found", sentence: "This project is no longer in the library, so its files cannot be shown." };
/** How long the question "is my project locked?" may go unanswered before it is asked again (A10). */
export const QUESTION_TIMEOUT_MS = 5_000;
/** The pause before a failed or unanswered question is asked again (A10). */
export const QUESTION_RETRY_MS = 2_000;
/** The pause before listening again to a lost event stream. */
const LISTEN_AGAIN_MS = STREAM_LISTEN_AGAIN_MS;

/** How long the question "which file holds it?" may go unanswered before the first file opens (Task R12). */
export const LOCATE_TIMEOUT_MS = 10_000;

/**
 * The file that holds the annotation `annotationId`, else the first of `files` (in their order) that
 * holds an annotation matching `words` with R1's `matchAnnotations`; none: undefined. An annotation
 * belongs to every file it is anchored on.
 */
export function fileOfFind(list: readonly AnnotationRecord[], files: readonly { id: string }[], find: { words?: string; annotationId?: string }): string | undefined {
  const on = (id: string) => list.filter((a) => a.pdfAnchors.some((x) => x.assetId === id));
  if (find.annotationId !== undefined) {
    const hit = files.find((f) => on(f.id).some((a) => a.id === find.annotationId));
    if (hit) return hit.id;
  }
  if (find.words !== undefined) return files.find((f) => matchAnnotations(on(f.id), find.words!).length > 0)?.id;
  return undefined;
}

const fileName = (a: Asset): string => a.path.split(/[\\/]/).pop() || a.path;

/**
 * The reader's heading once the source is read: its title as the heading's own text, so that the heading takes its
 * direction from the title (FR-995 (3); a `dir="auto"` element inside would hide the letters from the heading's own).
 */
function ReaderTitle({ title }: { title: string }) {
  return title ? (
    <UserText as="h1" id="ao-reader-title">
      {title}
    </UserText>
  ) : (
    <h1 id="ao-reader-title">Reader</h1>
  );
}

function failureOf(err: unknown): ReaderStateKind | "no-source" {
  // FR-756 (R586 M5): given up at the time limit — not said to be out of reach.
  if (isNoAnswerInTime(err)) return "no-answer";
  if (err instanceof ApiClientError) {
    if (err.status === 423) return "locked";
    if (err.status === 0) return "unreachable";
    if (err.status === 404) return "no-source";
  }
  return "other";
}

/**
 * `firstReadMs` (FR-756): how long the source and the library's mode are waited for ("Opening the source…"), and, in the
 * screen, each part of the PDF for its answer to begin. `streamOpenMs` (R597): how long the library's event stream is
 * waited for to open before it is closed and tried afresh after the usual pause.
 */
export function ReaderRoute({ client, loc, firstReadMs = FIRST_READ_TIMEOUT_MS, streamOpenMs = STREAM_OPEN_TIMEOUT_MS, streamQuietMs = STREAM_QUIET_TIMEOUT_MS }: { client: ApiClient; loc: AppLocation; firstReadMs?: number; streamOpenMs?: number; streamQuietMs?: number }) {
  /**
   * FR-1209: the library the source on screen was read from, named on every request of the library (the source's
   * highlights and notes, the parts of its PDF, the project question), so the service refuses one made after another
   * library took its place unheard. Set in the render, below: only while a source is shown, nothing has ended, and what
   * is loaded was loaded for the address now shown; otherwise none, so the first reads of a source name nothing.
   */
  const held = useRef<string | undefined>(undefined);
  /** FR-1209: ends the reader as closed when a request named for its library was refused; filled while it listens. */
  const otherLibrary = useRef<((named: string) => void) | undefined>(undefined);
  /** Made once for the client (new api objects would make the reads repeat); the event stream is the client's own. */
  const named = useMemo(() => namingLibrary(client, { library: () => held.current, refused: (id) => otherLibrary.current?.(id) }), [client]);
  const api = useMemo(() => readerApi(named), [named]);
  const library = useMemo(() => libraryApi(named), [named]);
  const q = new URLSearchParams(loc.search);
  const projectId = q.get("project") ?? "";
  const sourceId = q.get("source") ?? "";
  const asked = q.get("asset") ?? undefined;
  const annotationId = q.get("annotation") ?? undefined;
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [ended, setEnded] = useState<Ended | undefined>(undefined);
  const key = `${projectId}\n${sourceId}`;
  // This route is not mounted anew for another source: in the render of a new address `loaded` is still the earlier
  // source's, and the first reads of the new one must not name the earlier one's library.
  held.current = loaded.kind === "ready" && !ended && loaded.loadedFor === key ? loaded.libraryId : undefined;
  /** Task R12: the words of a search hit, held until the screen has them. */
  const [find, setFind] = useState<{ key: string; words: string } | undefined>(undefined);
  /** Task R12: the file that holds the first match or the annotation asked for, once asked (none: the first file). */
  const [located, setLocated] = useState<{ key: string; assetId: string | undefined } | undefined>(undefined);
  /**
   * The source's annotations as asked for to choose the file, held only from the answer to the screen's
   * first render (a ref, read once and emptied: R222). Emptied too when the reader ends or fails and
   * with the route, so that nothing of them (decrypted quotes and notes) is kept here.
   */
  const handed = useRef<{ key: string; annotations: AnnotationRecord[] } | undefined>(undefined);
  /** The reader was reached by "Show in the reader" but its words were dropped on the way: said once. */
  const [notCarried, setNotCarried] = useState<string | undefined>(undefined);
  const words = find?.key === key ? find.words : undefined;
  /** Moves on with "Open again" on the route's own failure: the source is read again. */
  const [attempt, setAttempt] = useState(0);
  /**
   * FR-795 (R796 ruling 21): the service says the library's folder is gone (`libraryFolder.gone`, in `library.state` and
   * in `source.wait` frames of its own); the screen then keeps the document while a part of it is refused. Kept through a
   * lost stream: the next stream's first state says it again.
   */
  const [folderGone, setFolderGone] = useState(false);
  /**
   * FR-795 (fix round, I1; second fix round, point 3): moves on with the adoption's state, the `library.state` that says
   * this library open with no `libraryFolder` after the folder was said gone (the change from gone to back, counted once;
   * a state of a healthy library is not one). Only this lets the parts of the file that waited for the folder be asked
   * again; the folder's own `source.wait` frame `{ libraryFolder: null }` comes inside the adoption, before it is complete.
   */
  const [openAgain, setOpenAgain] = useState(0);
  /** The folder has been said gone since the last adoption (kept through a lost stream). */
  const goneSaid = useRef(false);
  /**
   * FR-795 (second fix round, point 1): whether the project is encrypted, as the last answer to the A9 question said;
   * undefined until one came. A frame that says `projectsLocked` (the keys kept while the folder was gone are wiped) ends
   * the reader as locked unless this is false: a project whose kind was never learned counts as encrypted.
   */
  const encrypted = useRef<{ projectId: string; encrypted: boolean } | undefined>(undefined);
  /** Asks, while the reader is shown, whether its project is still there and unlocked (R8: the screen's list answered 404). */
  const askNow = useRef<(() => void) | undefined>(undefined);
  /** Ends the reader as locked, as its own question does (the screen met a 423: fourth fix round). */
  const lockNow = useRef<(() => void) | undefined>(undefined);

  // Nothing of the words or of the list outlives the reader ending or failing, nor the route.
  useEffect(() => {
    if (ended || loaded.kind === "failed") {
      setFind(undefined);
      handed.current = undefined;
    }
  }, [ended, loaded.kind]);
  useEffect(
    () => () => {
      handed.current = undefined;
    },
    [],
  );
  // Once the screen has been rendered with the list (it keeps its own, once), the route lets go of it.
  useEffect(() => {
    if (handed.current && loaded.kind === "ready" && !wantsLocating) handed.current = undefined;
  });

  // Task R12: which file holds the first matching annotation (or the annotation named)? Only when there
  // is a choice to make: several PDFs and no file named in the address.
  const files = loaded.kind === "ready" ? loaded.files : undefined;
  const wantsLocating = files !== undefined && !ended && !asked && files.length > 1 && (words !== undefined || annotationId !== undefined) && located?.key !== key;
  useEffect(() => {
    if (!wantsLocating || !files) return;
    const ac = new AbortController();
    const done = (assetId: string | undefined, annotations?: AnnotationRecord[]) => {
      if (ac.signal.aborted) return;
      handed.current = annotations ? { key, annotations } : undefined;
      setLocated({ key, assetId });
    };
    const timer = setTimeout(() => {
      ac.abort();
      setLocated({ key, assetId: undefined });
    }, LOCATE_TIMEOUT_MS);
    api
      .listAnnotations(projectId, sourceId, ac.signal)
      .then((r) => done(fileOfFind(r.annotations, files, { ...(words !== undefined ? { words } : {}), ...(annotationId !== undefined ? { annotationId } : {}) }), r.annotations))
      .catch(() => done(undefined));
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
    // `words` is read when the question is asked; it only changes after it was answered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsLocating, files, api, projectId, sourceId, key, annotationId]);

  useEffect(() => {
    if (!projectId || !sourceId) return;
    let live = true;
    const ac = new AbortController();
    setLoaded({ kind: "loading" });
    setEnded(undefined);
    // FR-1209: the reads below are first reads (of a source, or of the same one again): they name no library.
    held.current = undefined;
    // FR-756: both reads are given up together if they have not both settled within the limit (the requests cancelled);
    // the failure of one cancels the other at once (R605 M6).
    readWithin((signal) => allOrCancel(signal, [(sg) => library.sources.get(projectId, sourceId, { signal: sg }), (sg) => library.libraries.list({ signal: sg })]), firstReadMs, ac.signal)
      .then(([file, libs]) => {
        if (!live) return;
        const files: ReaderFile[] = file.assets.filter((a) => isReadablePdf(a)).map((a) => ({ id: a.id, name: fileName(a), ...(missingNow(a) ? { missing: true as const } : {}) }));
        // Task R12: the words are taken only when there is a file to open; with none they are dropped at
        // once, so that nothing holds them while "No PDF" is shown. An idempotent take (a second read of
        // the source keeps what the first took).
        const k = `${projectId}\n${sourceId}`;
        const taken = takePendingFind(projectId, sourceId);
        if (files.length === 0) {
          setFind(undefined);
          setNotCarried(undefined);
        } else {
          setFind((cur) => (taken !== undefined ? { key: k, words: taken } : cur?.key === k ? cur : undefined));
          const dropped = taken === undefined && takeFindDropped(projectId, sourceId);
          setNotCarried((cur) => (dropped ? k : cur === k ? cur : undefined));
        }
        const title = file.source.title?.variants?.[0]?.value ?? "";
        setLoaded({
          kind: "ready",
          title,
          files,
          ...(file.source.availability ? { availability: file.source.availability } : {}),
          // No library open, or one open read-only: nothing can be changed.
          readOnly: libs.current?.mode !== "read-write",
          ...(libs.current?.libraryId ? { libraryId: libs.current.libraryId } : {}),
          loadedFor: k,
        });
      })
      .catch((err: unknown) => {
        if (live) setLoaded({ kind: "failed", state: failureOf(err) });
      });
    return () => {
      live = false;
      ac.abort();
    };
  }, [library, projectId, sourceId, attempt, firstReadMs]);

  // A9: the library's state, while the reader is shown.
  const watching = loaded.kind === "ready" && !ended ? (loaded.libraryId ?? "") : undefined;
  useEffect(() => {
    if (watching === undefined) return;
    const ac = new AbortController();
    const end = (why: Ended) => {
      if (ac.signal.aborted) return;
      ac.abort();
      setEnded(why);
      // Fourth fix round, point 1: what was loaded of the source (its title and files, given only with the key) goes at a
      // "locked" end, and at a "closed" one unless the project is known plain (a close locks every encrypted project).
      const plain = encrypted.current?.projectId === projectId && !encrypted.current.encrypted;
      if (why === "locked" || (why === "closed" && !plain)) setLoaded((l) => (l.kind === "ready" ? { ...l, title: "", files: [] } : l));
    };
    if (!watching) return end("closed");
    /** A question is out or a retry is waiting: states arriving meanwhile only ask for one more question after. */
    let asking = false;
    let askAgain = false;
    /** Waits `ms`, or less if the reader goes (then false). */
    const pause = (ms: number) =>
      new Promise<boolean>((resolve) => {
        if (ac.signal.aborted) return resolve(false);
        const stop = () => {
          clearTimeout(t);
          resolve(false);
        };
        const t = setTimeout(() => {
          ac.signal.removeEventListener("abort", stop);
          resolve(true);
        }, ms);
        ac.signal.addEventListener("abort", stop, { once: true });
      });
    /** One request: is this project still unlocked? True once answered (and acted on); false when it failed or took over QUESTION_TIMEOUT_MS. */
    const question = async (): Promise<boolean> => {
      const rq = new AbortController();
      const stop = () => rq.abort();
      ac.signal.addEventListener("abort", stop, { once: true });
      const giveUp = setTimeout(() => rq.abort(), QUESTION_TIMEOUT_MS);
      try {
        const { projects } = await named.request<{ projects: ProjectSummary[] }>("GET", "/projects", { signal: rq.signal });
        if (ac.signal.aborted) return true;
        const mine = projects.find((p) => p.id === projectId);
        if (mine) encrypted.current = { projectId, encrypted: mine.encrypted === true };
        if (!mine) end("gone");
        else if (mine.unlocked === false) end("locked");
        return true;
      } catch {
        return false;
      } finally {
        clearTimeout(giveUp);
        ac.signal.removeEventListener("abort", stop);
      }
    };
    /**
     * Asks whether this project is still unlocked (A9). It never fails open (A10): a question that
     * fails or is not answered in QUESTION_TIMEOUT_MS is asked again after QUESTION_RETRY_MS, and so on
     * while the reader is shown, one request at a time; the reader is not ended because it failed.
     */
    const ask = async () => {
      if (asking) {
        askAgain = true;
        return;
      }
      asking = true;
      try {
        do {
          askAgain = false;
          while (!ac.signal.aborted && !(await question())) {
            if (!(await pause(QUESTION_RETRY_MS))) return;
          }
        } while (askAgain && !ac.signal.aborted);
      } finally {
        asking = false;
      }
    };
    /** `projectsLocked`: the service wiped the kept keys; a project not known to be plain ends as locked (point 1). */
    const lockedWhileGone = (folder: unknown) => libraryFolderOf(folder)?.projectsLocked === true && !(encrypted.current?.projectId === projectId && !encrypted.current.encrypted);
    const listen = async () => {
      while (!ac.signal.aborted) {
        try {
          // FR-756 (R597): a stream not opened within the limit is closed and, after the pause below, opened afresh; the
          // service sends the library's state first on every opening, which asks the project question again.
          for await (const e of library.events({ signal: ac.signal, openWithinMs: streamOpenMs, quietWithinMs: streamQuietMs })) {
            if (!e.data || typeof e.data !== "object") continue;
            if (e.type === "source.wait") {
              const w = e.data as { libraryFolder?: unknown };
              // Second fix round (point 3): this frame can say the folder is gone, never that it is back; only the
              // library's state clears it, so that a refusal handled after the folder's null frame still waits.
              if (libraryFolderOf(w.libraryFolder)?.gone === true) {
                goneSaid.current = true;
                setFolderGone(true);
              }
              if (lockedWhileGone(w.libraryFolder)) return end("locked");
              continue;
            }
            if (e.type !== "library.state") continue;
            const d = e.data as LibraryState & { libraryFolder?: unknown };
            const gone = d.open !== false && libraryFolderOf(d.libraryFolder)?.gone === true;
            if (gone) goneSaid.current = true;
            setFolderGone(gone);
            if (d.open === false || (d.libraryId !== undefined && d.libraryId !== watching)) return end("closed");
            if (lockedWhileGone(d.libraryFolder)) return end("locked");
            if (libraryFolderOf(d.libraryFolder) === null && goneSaid.current) {
              goneSaid.current = false;
              setOpenAgain((n) => n + 1);
            }
            if (d.mode) {
              const readOnly = d.mode !== "read-write";
              setLoaded((l) => (l.kind === "ready" && l.readOnly !== readOnly ? { ...l, readOnly } : l));
            }
            void ask();
          }
        } catch {
          // The stream was lost: listened to again below.
        }
        if (ac.signal.aborted) return;
        await new Promise<void>((r) => {
          const stop = () => (clearTimeout(t), r());
          // The pause's listener goes when its timer fires, so a long outage leaves none behind (R658, as review M4).
          const t = setTimeout(() => {
            ac.signal.removeEventListener("abort", stop);
            r();
          }, LISTEN_AGAIN_MS);
          ac.signal.addEventListener("abort", stop, { once: true });
        });
      }
    };
    void listen();
    askNow.current = () => void ask();
    lockNow.current = () => end("locked");
    // FR-1209: a request named for this library was refused because another one is open: the reader ends as it does
    // when the stream says so. Only while that library is still the one named (a late refusal changes nothing); the
    // name goes at once, so nothing more is sent for it. This runs before the refused request's own handler.
    otherLibrary.current = (id) => {
      if (id !== watching || held.current !== id) return;
      held.current = undefined;
      end("closed");
    };
    return () => {
      askNow.current = undefined;
      lockNow.current = undefined;
      otherLibrary.current = undefined;
      ac.abort();
    };
  }, [named, library, projectId, watching, streamOpenMs, streamQuietMs]);

  if (!projectId || !sourceId) {
    return (
      <main className="ao-page" aria-labelledby="ao-reader-none">
        <h1 id="ao-reader-none">Reader</h1>
        <p>No source is named in this address. Open a source in the library and choose “Read the PDF”.</p>
      </main>
    );
  }
  if (loaded.kind === "loading") {
    return (
      <main className="ao-page ao-reader-page" aria-labelledby="ao-reader-title">
        <h1 id="ao-reader-title">Reader</h1>
        <p role="status">Opening the source…</p>
      </main>
    );
  }
  if (loaded.kind === "failed") {
    const state = loaded.state;
    const s = state === "no-source" ? { heading: "Source not found", sentence: "This source is not in this project, so there is nothing to read." } : READER_STATES[state];
    const offer = state === "no-source" ? "none" : offerFor(state);
    return (
      <main className="ao-page ao-reader-page" aria-labelledby="ao-reader-title">
        <h1 id="ao-reader-title">Reader</h1>
        <ReaderStateView heading={s.heading} sentence={s.sentence} focus>
          {offer === "library" && <LibraryLink projectId={projectId} />}
          {offer === "open-again" && (
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>
              Open again
            </button>
          )}
        </ReaderStateView>
      </main>
    );
  }
  const { files: pdfs, title, availability, readOnly } = loaded;
  if (ended) {
    const s = ended === "locked" ? READER_STATES.locked : ended === "gone" ? GONE : CLOSED;
    return (
      <main className="ao-page ao-reader-page" aria-labelledby="ao-reader-title">
        <ReaderTitle title={title} />
        <ReaderStateView heading={s.heading} sentence={s.sentence} focus>
          <LibraryLink projectId={projectId} />
        </ReaderStateView>
      </main>
    );
  }
  if (wantsLocating) {
    return (
      <main className="ao-page ao-reader-page" aria-labelledby="ao-reader-title">
        <ReaderTitle title={title} />
        <p role="status">{words !== undefined ? "Looking for the words…" : "Looking for that highlight or note…"}</p>
      </main>
    );
  }
  const assetId = pdfs.find((f) => f.id === asked)?.id ?? (located?.key === key ? pdfs.find((f) => f.id === located.assetId)?.id : undefined) ?? (pdfs.find((f) => !f.missing) ?? pdfs[0])?.id;
  return (
    <main className="ao-page ao-reader-page" aria-labelledby="ao-reader-title">
      <ReaderTitle title={title} />
      {pdfs.length > 1 && assetId && (
        <fieldset className="ao-reader-files">
          <legend>File</legend>
          {pdfs.map((f) => (
            <label key={f.id}>
              <input
                type="radio"
                name="ao-reader-file"
                value={f.id}
                checked={f.id === assetId}
                onChange={() => {
                  // A file chosen by hand: the search's words were for the file that opened.
                  setFind(undefined);
                  setNotCarried(undefined);
                  handed.current = undefined;
                  navigate(readerHref(projectId, sourceId, { assetId: f.id }), { replace: true });
                }}
              />
              <UserText>{f.name}</UserText>
            </label>
          ))}
        </fieldset>
      )}
      {notCarried === key && (
        <p role="status" className="ao-reader-notice">
          {FIND_NOT_CARRIED}
        </p>
      )}
      {assetId ? (
        <ReaderScreen
          key={`${projectId}\n${sourceId}\n${assetId}`}
          api={api}
          projectId={projectId}
          sourceId={sourceId}
          assetId={assetId}
          {...(annotationId ? { annotationId } : {})}
          {...(words !== undefined ? { findWords: words, onFindDone: () => setFind(undefined) } : {})}
          {...(handed.current?.key === key ? { preloadedAnnotations: handed.current.annotations } : {})}
          readOnly={readOnly}
          {...(availability ? { availability } : {})}
          onProjectInDoubt={() => askNow.current?.()}
          onLocked={() => lockNow.current?.()}
          firstReadMs={firstReadMs}
          folderGone={folderGone}
          openAgain={openAgain}
        />
      ) : (
        <ReaderStateView heading="No PDF" sentence="This source has no PDF that can be shown here." />
      )}
    </main>
  );
}
