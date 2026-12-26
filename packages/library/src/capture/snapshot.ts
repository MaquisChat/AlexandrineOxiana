/**
 * The platform's metadata JSON (yt-dlp info JSON, gallery-dl metadata) → the stored snapshot and a
 * SourceDraft with field evidence (spec 5.1, 5.8).
 *
 * The stored snapshot (`stripSnapshot`) never keeps:
 * - request headers, cookies, tokens, signatures, sessions, passwords, credentials or JWTs: any key
 *   one of whose words (split on `_ - .` and camelCase) is in SECRET_WORDS, or that has the word pair
 *   api/access/private/secret + key (a bare `key`, e.g. `extractor_key`, is kept), plus
 *   `headers`/`http_headers`;
 * - signed, expiring or tracking media links: `url`, `formats`, `requested_*`, `subtitles`,
 *   `automatic_captions`, `thumbnail(s)`, `manifest_url`, `fragment_base_url`, `fragments`,
 *   gallery-dl's `display_url`/`video_url`;
 * - what a platform says about the person who is signed in (FR-1034, `aboutSignedIn`): whether they liked or
 *   saved the post, whether they follow the account, whether a picture is for close friends or subscribers only (they
 *   are one, then), when they last watched a highlight (`post_date`);
 * - the tool's local file paths (`filepath`, `*_filename`, `__*`, and any string value that starts
 *   with the home folder, a temp folder, the app's private folder for working copies or the library);
 * and every remaining string that is an http(s) URL loses its query and fragment (a platform page
 * link becomes its canonical form, which keeps only YouTube's `v`/`list`).
 *
 * The place of a post is kept or taken out by the project's rule for places (FR-1034): `hasPlace`, `withoutPlace`.
 */
import { homedir, tmpdir } from "node:os";
import type { FieldEvidence, SourceDraft } from "@ao/core";
import { privateFolders } from "../working-copies.js";
import type { ClassifiedUrl } from "./platforms.js";
import { classifyUrl } from "./platforms.js";

export type CaptureTool = "yt-dlp" | "gallery-dl";

const DROP_KEYS = new Set([
  "formats", "http_headers", "headers", "_http_headers", "filepath", "filename", "infojson_filename",
  "url", "manifest_url", "fragment_base_url", "fragments", "subtitles", "automatic_captions",
  "thumbnail", "thumbnails", "display_url", "video_url",
]);
const SECRET_WORDS = new Set([
  "cookie", "cookies", "token", "tokens", "auth", "authorization", "authentication", "bearer", "csrf", "xsrf",
  "password", "passwd", "secret", "signature", "sig", "session", "sessionid", "apikey", "accesskey", "privatekey", "secretkey",
  "credential", "credentials", "jwt",
]);
/** Words that name a secret when directly followed by `key` (`api_key`, `AccessKeyId`); a bare `key` is kept (`extractor_key`). */
const KEY_PREFIXES = new Set(["api", "access", "private", "secret"]);
/**
 * What a platform says about the signed-in person, by the words of the key (`hasLiked` is `has_liked`): gallery-dl's own
 * names (`liked`, `count_saved`, `count_mutual`, `friendship_status`, `followed_by_viewer`) and the platforms' names in
 * what it passes on as it came (a person's record from Instagram, a whole post from TikTok). yt-dlp gives none: its
 * `is_favorited` is the channel owner's heart on a comment, and is kept, as every count of the post is.
 */
const SIGNED_IN_KEYS = new Set([
  "liked", "has_liked", "digged", "user_digged", "collected", "saved", "has_saved", "count_saved", "edge_saved_media", "relation", "friendship_status",
  "audience", "subscription",
]);
const SIGNED_IN_WORDS = new Set(["viewer", "mutual"]);
/** The names a place has in the details: gallery-dl's four (Instagram), yt-dlp's one (YouTube), TikTok's, and the address in a person's record from Instagram. */
const PLACE_KEYS = new Set([
  "location", "location_id", "location_name", "location_slug", "location_url", "location_created", "content_location", "poi",
  "latitude", "longitude", "address_street", "city_name", "zip", "business_address_json",
]);
/** Absolute paths that point into a user's home, a temp folder or a library (never stored). */
const LOCAL_PATH = /^(\/home\/|\/Users\/|\/root\/|\/tmp\/|\/var\/folders\/|\/private\/(var|tmp)\/|[A-Za-z]:\\(Users|Windows\\Temp)\\|~\/)/;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * FR-1036: where a file of the picture tool stands in its post, by the file's details: the pictures by their number, a
 * song after them (a TikTok post's has the number 0). The files' names do not sort in the order of the post.
 */
export function placeInPost(details: unknown): number {
  return isRecord(details) && details.type !== "audio" && typeof details.num === "number" ? details.num : Number.MAX_SAFE_INTEGER;
}

/** The words of a key: split on `_`, `-`, `.` and camelCase, lower-cased. */
export function keyWords(k: string): string[] {
  return k
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

function dropKey(k: string): boolean {
  const lower = k.toLowerCase();
  if (DROP_KEYS.has(lower) || lower.startsWith("requested_") || k.startsWith("__") || lower.endsWith("_filename") || lower.endsWith("_filepath")) return true;
  const words = keyWords(k);
  return words.some((w, i) => SECRET_WORDS.has(w) || (w === "key" && i > 0 && KEY_PREFIXES.has(words[i - 1]!)));
}

/** FR-1034: `following` is a count in a profile's record, and yes or no about the signed-in person elsewhere. */
function aboutSignedIn(k: string, value: unknown): boolean {
  const words = keyWords(k);
  const name = words.join("_");
  return SIGNED_IN_KEYS.has(name) || words.some((w) => SIGNED_IN_WORDS.has(w)) || name.startsWith("profile_context") || (name === "following" && typeof value === "boolean");
}

/** A URL without credentials, query or fragment; a platform page link in its canonical form. */
function cleanUrl(s: string): string | undefined {
  if (!/^https?:\/\/\S+$/i.test(s)) return undefined;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return undefined;
  }
  const c = classifyUrl(s);
  if (c.platform !== "other" && c.kind !== "unknown") return c.canonicalUrl;
  return `${u.protocol}//${u.host}${u.pathname}`;
}

export interface StripOptions {
  /** Further absolute folders whose paths must not be stored (e.g. the library root). */
  localPrefixes?: string[];
}

/** A deep copy without anything that must never be stored (see the module comment). */
export function stripSnapshot<T>(value: T, opts: StripOptions = {}): T {
  const prefixes = [homedir(), tmpdir(), ...privateFolders(), ...(opts.localPrefixes ?? [])].filter((p) => p && p.length > 1);
  const local = (s: string) => LOCAL_PATH.test(s) || prefixes.some((p) => s.startsWith(p));
  const DROP = Symbol("drop");
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return local(v) ? DROP : (cleanUrl(v) ?? v);
    if (Array.isArray(v)) return v.map(walk).filter((x) => x !== DROP);
    if (isRecord(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        // People's comments are stored only in the comments file, and only when asked for (FR-1007).
        if (dropKey(k) || aboutSignedIn(k, x) || (k === "post_date" && v.type === "highlight") || (k === "comments" && Array.isArray(x))) continue;
        const w = walk(x);
        if (w !== DROP) out[k] = w;
      }
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

const isPlaceKey = (k: string): boolean => PLACE_KEYS.has(keyWords(k).join("_"));
const isNothing = (v: unknown): boolean => v === undefined || v === null || v === "" || (typeof v === "object" && Object.keys(v).length === 0);

/** FR-1034: the details of a post (or a list of them) say where it was made. */
export function hasPlace(details: unknown): boolean {
  if (Array.isArray(details)) return details.some(hasPlace);
  return isRecord(details) && Object.entries(details).some(([k, v]) => (isPlaceKey(k) ? !isNothing(v) : hasPlace(v)));
}

/** FR-1034: a copy of the details without the place; everything else stays as it is. */
export function withoutPlace<T>(details: T): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    return isRecord(v) ? Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (isPlaceKey(k) ? [] : [[k, walk(x)]]))) : v;
  };
  return walk(details) as T;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined);

/** gallery-dl dates are UTC `YYYY-MM-DD HH:MM:SS`. */
function gdlTimestamp(v: unknown): number | undefined {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(v) : null;
  if (!m) return undefined;
  const t = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) / 1000;
  return Number.isFinite(t) ? t : undefined;
}

/**
 * The number of the one story that an Instagram address names (`/stories/<name>/<number>/`, or one shared out of a
 * highlight), or undefined. The picture tool gives every story the id and the day of the person or the highlight it is
 * taken from (`post_shortcode`, `post_date`); its own are `media_id` and `date`. The video tool gives the number in letters.
 */
export function storyNumber(c: ClassifiedUrl): string | undefined {
  if (c.platform !== "instagram" || c.postId) return undefined;
  const u = new URL(c.canonicalUrl);
  return /^\/stories\/[^/]+\/(\d+)/.exec(u.pathname)?.[1] ?? (u.pathname.startsWith("/s/") ? /^\?story_media_id=(\d+)/.exec(u.search)?.[1] : undefined);
}

/** An Instagram number as Instagram writes it in letters. */
function inLetters(number: string): string {
  let s = "";
  for (let n = BigInt(number); n > 0n; n /= 64n) s = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[Number(n % 64n)]! + s;
  return s;
}

/**
 * The snapshot used for verification and kept in provenance: the stripped platform JSON plus the
 * identity keys the checks read (`id`, `owner_username`, `timestamp`) when the tool names them
 * differently. Added keys are derived only from the tool's own fields, and never overwrite. Two exceptions: the id of the
 * Instagram story that was asked for is its number, as in its address, also when the tool gives it in letters; and the day a
 * YouTube premiere or past stream was shown (`release_timestamp`) takes the place of the day it was put in, which may
 * differ by days or years; that one stays in the stored details.
 */
export function verificationSnapshot(stripped: Record<string, unknown>, c: ClassifiedUrl, tool: CaptureTool): Record<string, unknown> {
  const s: Record<string, unknown> = { ...stripped };
  const add = (k: string, v: unknown) => {
    if (s[k] === undefined && v !== undefined) s[k] = v;
  };
  const story = storyNumber(c);
  if (tool === "gallery-dl") {
    const author = isRecord(s.author) ? s.author : {};
    // Of the three addresses of a highlight only its number is one that opens it (FR-1036). One story has a number of its own.
    add("id", (story ? str(s.media_id) : c.kind === "story-highlight" ? (str(s.post_id) ?? c.postId) : undefined) ?? str(s.post_shortcode) ?? str(s.shortcode) ?? str(s.id));
    add("title", str(s.highlight_title));
    add("owner_username", str(s.username) ?? str(author.uniqueId));
    add("timestamp", (story ? gdlTimestamp(s.date) : undefined) ?? gdlTimestamp(s.post_date) ?? gdlTimestamp(s.date) ?? (typeof s.createTime === "number" ? s.createTime : undefined));
    add("description", str(s.desc));
  }
  if (story && s.id === inLetters(story)) s.id = story;
  if (c.platform === "youtube" && typeof s.release_timestamp === "number") {
    s.timestamp = s.release_timestamp;
    delete s.upload_date;
  }
  // A post without a caption and without a title of its own is named by its platform and number, as in a browser capture.
  if (c.platform !== "other" && str(s.id) && !(str(s.title) ?? str(s.fulltitle) ?? captionLine(s))) s.title = `${c.platform} post ${str(s.id)}`;
  if (c.platform === "tiktok") add("owner_username", str(s.uploader)); // TikTok's uploader is the handle; uploader_id is numeric
  if (c.platform === "instagram") add("owner_username", str(s.channel)); // yt-dlp's channel is the handle; uploader_id is numeric
  return s;
}

const captionLine = (s: Record<string, unknown>) => str(s.description) ?? str(s.desc) ?? str(s.caption);

export function firstLine(text: string | undefined, max = 120): string | undefined {
  const line = text?.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) return undefined;
  const chars = Array.from(line);
  return chars.length <= max ? line : chars.slice(0, max).join("").trimEnd();
}

function language(v: unknown): string {
  if (typeof v !== "string" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(v)) return "und";
  try {
    return Intl.getCanonicalLocales(v)[0] ?? "und";
  } catch {
    return "und";
  }
}

function utcDate(ts: number): string | undefined {
  const d = new Date(ts * 1000);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

export interface DraftResult {
  draft: SourceDraft;
  evidence: FieldEvidence[];
  postId?: string;
  canonicalUrl: string;
}

/**
 * Builds the draft from the verification snapshot. Every value comes from the platform JSON and
 * carries `platform-json` evidence with the JSON path it was read from.
 */
export function buildDraft(snap: Record<string, unknown>, raw: Record<string, unknown>, c: ClassifiedUrl, tool: CaptureTool, at: string): DraftResult {
  const evidence: FieldEvidence[] = [];
  const ev = (field: string, value: unknown, ref: string) => evidence.push({ field, value, source: { kind: "platform-json", provider: tool, ref }, at });
  const p = c.platform === "other" ? "other" : c.platform;

  const idRef = tool === "gallery-dl" ? (storyNumber(c) && str(raw.media_id) ? "/media_id" : c.kind === "story-highlight" && str(raw.post_id) ? "/post_id" : str(raw.post_shortcode) ? "/post_shortcode" : str(raw.shortcode) ? "/shortcode" : "/id") : "/id";

  // Title: YouTube's title; elsewhere the caption's first line (max 120 characters), or a highlight's own title, or the post's number.
  let title: string | undefined;
  if (p === "youtube") {
    title = str(snap.title) ?? str(snap.fulltitle);
    if (title) ev("/title", title, str(snap.title) ? "/title" : "/fulltitle");
  } else {
    const key = str(raw.description) ? "description" : str(raw.desc) ? "desc" : str(raw.caption) ? "caption" : undefined;
    title = key ? firstLine(raw[key] as string) : undefined;
    if (title) ev("/title", title, `/${key}`);
    else if ((title = str(snap.title))) ev("/title", title, str(raw.title) ? "/title" : str(raw.highlight_title) ? "/highlight_title" : idRef);
  }
  const lang = language(snap.language);

  // Creator: display name plus handle.
  let handle: string | undefined;
  let handleRef: string | undefined;
  let name: string | undefined;
  let nameRef: string | undefined;
  /** First present value among JSON paths (`author/uniqueId` reads nested objects). */
  const pick = (paths: string[]): [string | undefined, string | undefined] => {
    for (const path of paths) {
      let cur: unknown = raw;
      for (const k of path.split("/")) cur = isRecord(cur) ? cur[k] : undefined;
      const v = str(cur);
      if (v) return [v, `/${path}`];
    }
    return [undefined, undefined];
  };
  if (p === "youtube") {
    [name, nameRef] = pick(["channel", "uploader"]);
    [handle, handleRef] = pick(["uploader_id"]);
  } else if (p === "tiktok") {
    [name, nameRef] = pick(["channel", "author/nickname", "creator"]);
    [handle, handleRef] = pick(["uploader", "author/uniqueId"]);
  } else if (tool === "gallery-dl") {
    [name, nameRef] = pick(["fullname"]);
    [handle, handleRef] = pick(["username", "owner_username"]);
  } else {
    [name, nameRef] = pick(["uploader"]);
    [handle, handleRef] = pick(["channel", "owner_username"]);
  }
  const creators: SourceDraft["creators"] = [];
  if (name || handle) {
    creators.push({ ...(name ? { literal: name } : {}), role: p === "youtube" ? "channel" : "uploader", ...(handle ? { handle } : {}) });
    // A video of several channels together names them all, its own first (`creators` also holds the artists of a song).
    const together = p === "youtube" && Array.isArray(raw.creators) ? raw.creators.map(str) : [];
    if (together.length > 1 && together[0] === name) for (const other of together.slice(1)) if (other) creators.push({ literal: other, role: "channel" });
    ev("/creators", creators, handleRef ?? nameRef!);
  }

  // Date: the timestamp (UTC), else upload_date; every date the platform gives is evidence.
  let issued: string | undefined;
  const tsKey = p === "youtube" && typeof raw.release_timestamp === "number" ? "release_timestamp" : typeof raw.timestamp === "number" ? "timestamp" : raw.post_date && !(tool === "gallery-dl" && storyNumber(c) && gdlTimestamp(raw.date) !== undefined) ? "post_date" : raw.date ? "date" : typeof raw.createTime === "number" ? "createTime" : undefined;
  const ts = typeof snap.timestamp === "number" ? snap.timestamp : undefined;
  if (ts !== undefined && tsKey) {
    issued = utcDate(ts);
    if (issued) ev("/issued", issued, `/${tsKey}`);
  }
  const ud = typeof snap.upload_date === "string" ? /^(\d{4})(\d{2})(\d{2})$/.exec(snap.upload_date) : null;
  if (ud) {
    const d = `${ud[1]}-${ud[2]}-${ud[3]}`;
    issued ??= d;
    ev("/issued", d, "/upload_date");
  }

  // Identity: the post id and the link.
  const given = str(snap.id);
  // For a film that must be paid YouTube's answer is another video, its trailer. The source keeps the id that was asked
  // for, and the platform's is the evidence beside it, so that the check finds the difference (FR-1030).
  const postId = (p === "youtube" ? c.postId : undefined) ?? given ?? c.postId;
  if (given) ev("/identifiers/platformPostId", given, idRef);
  let url = c.canonicalUrl;
  const pageKey = str(raw.webpage_url) ? "webpage_url" : str(raw.post_url) ? "post_url" : undefined;
  if (pageKey) {
    const page = classifyUrl(raw[pageKey] as string);
    const found = page.platform === c.platform && page.postId && page.postId === (given ?? postId) ? page.canonicalUrl : url;
    if (page.postId === postId) url = found;
    ev("/identifiers/url", found, `/${pageKey}`);
  }

  const type: SourceDraft["type"] = p === "instagram" || c.kind === "carousel" ? "social-post" : "video";
  const draft: SourceDraft = {
    projectIds: [],
    type,
    title: { variants: [{ lang, kind: "original", value: title ?? "" }] },
    creators,
    ...(issued ? { issued } : {}),
    accessed: at,
    identifiers: { platform: p, ...(postId ? { platformPostId: postId } : {}), url },
    caseAttributes: {},
    availability: { status: "available" },
    collectionIds: [],
    tagIds: [],
    participantIds: [],
  };
  return { draft, evidence, ...(postId ? { postId } : {}), canonicalUrl: url };
}
