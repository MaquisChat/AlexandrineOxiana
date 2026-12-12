import { useEffect, useId, useRef, useState } from "react";
import { COMMENTS_TEXT as words, type CommentAuthor, type SavedCommentsResponse, type SavedCommentView } from "@ao/shared";
import { isProjectLocked, type LibraryApi } from "../api/library";
import { FIRST_READ_TIMEOUT_MS, readWithin } from "../api/firstRead";
import { libraryFolderOf } from "../api/sourceWait";
import { ApiClientError, type ServiceEvent } from "../api/client";
import { UserText } from "./UserText";
import "./SavedComments.css";

// A library.state frame can mean a lock or a change of rules. Never retain names across
// one, or while the screen's event stream is disconnected.
export function useCommentAccess() {
  const [access, setAccess] = useState<number | null>(null);
  const sequence = useRef(0);
  function frame(event?: ServiceEvent) {
    if (!event) return setAccess(null);
    if (event.type !== "library.state" && event.type !== "source.wait") return;
    const data = event.data as { open?: boolean; libraryFolder?: unknown } | null;
    const folder = libraryFolderOf(data?.libraryFolder);
    if (folder?.gone || folder?.otherLibrary || folder?.projectsLocked) setAccess(null);
    else if (event.type === "library.state") setAccess(data?.open ? ++sequence.current : null);
  }
  return { access, frame };
}

type Row = { comment: SavedCommentView; parent?: SavedCommentView };

// Source order among siblings, even when the reply precedes its parent. Never recurse
// through untrusted links or nest lists to arbitrary depth. Break cycles at the first unseen row.
function threads(comments: SavedCommentView[]): Row[] {
  const byId = new Map<string, SavedCommentView | undefined>();
  for (const c of comments) byId.set(c.id, byId.has(c.id) ? undefined : c);
  const children = new Map<SavedCommentView, SavedCommentView[]>();
  const roots: SavedCommentView[] = [];
  for (const c of comments) {
    const parent = c.parentId && byId.get(c.parentId);
    if (!parent || parent === c) roots.push(c);
    else {
      const list = children.get(parent) ?? [];
      list.push(c);
      children.set(parent, list);
    }
  }
  const rows: Row[] = [];
  const seen = new Set<SavedCommentView>();
  for (const root of [...roots, ...comments]) {
    if (seen.has(root)) continue;
    const stack: Row[] = [{ comment: root }];
    while (stack.length) {
      const row = stack.pop()!;
      if (seen.has(row.comment)) continue;
      seen.add(row.comment);
      rows.push(row);
      for (const child of children.get(row.comment)?.reverse() ?? []) stack.push({ comment: child, parent: row.comment });
    }
  }
  return rows;
}

function author(a: CommentAuthor, numbered: boolean): string {
  switch (a.kind) {
    case "name": return numbered ? words.unknown : a.text;
    case "number": return words.commenter(a.n);
    case "uploader": return words.uploader;
    case "unknown": return words.unknown;
  }
}

function formatter(timeZone?: string, time = false) {
  const options: Intl.DateTimeFormatOptions = {
    day: "numeric", month: "short", year: "numeric",
    ...(time && { hour: "2-digit", minute: "2-digit" }),
  };
  try {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-GB", options);
  }
}

function Comments({ data }: { data: SavedCommentsResponse }) {
  const { capturedAt, comments, total, replies, timeZone, pseudonymized } = data;
  const date = Date.parse(capturedAt);
  const capture = Number.isFinite(date) ? formatter(timeZone).format(date) : "";
  const stamp = formatter(timeZone, true);
  const partial = total > comments.length;
  // A shortened body can end one code unit early if the cut would split a surrogate pair.
  const shortened = comments.some(c => c.text.length >= 9999);
  return (
    <>
      <p>{pseudonymized || partial || shortened || !capture
        ? <>{words.shortNotice} {capture && <time dateTime={capturedAt}>{capture}</time>}</>
        : words.notice(capture)}</p>
      {pseudonymized && <p>{words.pseudonymized}</p>}
      <p>{words.count(total, replies)}</p>
      {partial && <p>{words.partial(total)}</p>}
      <ol className="ao-saved-comments">
        {threads(comments).map(({ comment, parent }, index) => (
          <li key={index} className={parent ? "ao-saved-comments__reply" : undefined}>
            {parent && <div className="ao-muted">{words.replyTo("")}<UserText>{author(parent.author, pseudonymized)}</UserText></div>}
            <strong><UserText>{author(comment.author, pseudonymized)}</UserText></strong>{" "}
            {comment.at && Number.isFinite(Date.parse(comment.at)) && <time className="ao-muted" dateTime={comment.at}>{stamp.format(Date.parse(comment.at))}</time>}
            <UserText as="p" className="ao-saved-comments__body">{comment.text}</UserText>
          </li>
        ))}
      </ol>
    </>
  );
}

interface Props {
  sources: LibraryApi["sources"];
  projectId: string;
  sourceId: string;
  access: number | string;
  initiallyOpen: boolean;
  onDismiss: () => void;
  onLocked?: () => void;
}

function ReadComments({ sources, projectId, sourceId, onLocked, onEmpty }: Props & { onEmpty: () => void }) {
  const [result, setResult] = useState<SavedCommentsResponse | null>();
  const locked = useRef(onLocked);
  locked.current = onLocked;
  useEffect(() => {
    const ac = new AbortController();
    readWithin(signal => sources.comments(projectId, sourceId, signal), FIRST_READ_TIMEOUT_MS, ac.signal)
      .then(data => { if (!ac.signal.aborted) setResult(data); })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        if (isProjectLocked(err)) locked.current?.();
        else if (err instanceof ApiClientError && err.status === 404) onEmpty();
        else setResult(null);
      });
    return () => ac.abort();
  }, [sources, projectId, sourceId]);
  if (result === undefined) return <p role="status">{words.loading}</p>;
  if (!result) return <p role="alert" className="ao-error">{words.unreadable}</p>;
  return <Comments data={result} />;
}

export function SavedComments(props: Props) {
  const [reading, setReading] = useState(props.initiallyOpen ? props.sources : null);
  const [empty, setEmpty] = useState<Props["access"]>();
  const id = useId();
  const open = reading === props.sources;
  function dismiss() {
    setReading(null);
    props.onDismiss();
  }
  if (props.access === empty) return null;
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="ao-pane-subtitle">{words.heading}</h3>
      <button type="button" aria-expanded={open} aria-controls={id + "-body"} onClick={() => open ? dismiss() : setReading(props.sources)}>
        {open ? words.hide : words.show}
      </button>
      <div id={id + "-body"}>
        {open && (
          <ReadComments key={props.access} {...props}
            onEmpty={() => { setEmpty(props.access); dismiss(); }}
            onLocked={() => { dismiss(); props.onLocked?.(); }}
          />
        )}
      </div>
    </section>
  );
}
