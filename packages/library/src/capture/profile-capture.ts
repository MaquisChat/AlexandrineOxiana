/**
 * Profile capture (spec 5.5): a whole YouTube channel or playlist, Instagram profile or TikTok
 * profile, re-run incrementally.
 *
 *   1. the cookie acknowledgement and the options are checked; then, before anything is
 *      downloaded, ONE audited `capture` decision for the run and the `store` checks (legal basis;
 *      with `includeComments` also `store` with `identifiable: true`, since comments are
 *      third-party personal data);
 *   2. the profile is enumerated (`flatList`, metadata only); a rate-limited enumeration waits
 *      60, 120 and 240 s (injectable `sleep`), then the run pauses (`paused-rate-limited`). Date limits
 *      are kept by each post's own date; where a list has none (YouTube) a few posts are asked for it
 *      (`limitEntries`), and a refused question ends the listing as a refused list does (FR-1006);
 *   3. the profile Source (type `social-post`, case attribute `genre: profile`, title = display
 *      name or handle, or a playlist's own title), the collection `Profile: <handle or P-code>`, and the dated profile
 *      snapshot (a derived asset of the profile source and `snapshots/…json`) are stored;
 *   4. every post not yet in the project is captured through the link-capture per-item path, with
 *      the run's import batch id (an ImportBatch of kind `profile-capture`,
 *      `imports/batch-<NNNN>/{batch.json, journal.jsonl}`) and the collection; after each stored
 *      post the journal, `profile.json` (`knownPostIds`) and `archive.txt` are updated in one change,
 *      so a re-run (after a pause or crash) resumes where it stopped. A rate-limited post waits
 *      60/120/240 s like the enumeration, then the run pauses. A known post that was saved in part is asked for
 *      again among them, and completed in its own source (FR-1072): it is no new post, neither in the counts nor in
 *      the batch, so undoing the run leaves its source;
 *   5. posts already known: an edited caption adds a new dated platform-metadata snapshot (an
 *      original; the first snapshot is never modified) and a title variant, rechecked; a post that
 *      is listed again after being missing has its `unavailable-on-platform` flag cleared;
 *   6. removed detection — only when the enumeration was complete (not cut short, not filtered by
 *      date, type or maximum, and the run not paused): known posts missing from the list get
 *      `availability: unavailable-on-platform` with `firstNoticedAt` (set once); in a playlist only
 *      the videos it lists itself as deleted or private (its maker may take others out);
 *   7. the report `reports/capture - modified <YYYY-MM-DD HHmm>.md` (plain language, no links, no
 *      paths) and the finished batch record are written, and the run is audited (`capture.profile`).
 *
 * Files under `profiles/<platform>-<handle>/` and `imports/` are encrypted (`.enc`) in encrypted
 * projects; when the project's rules pseudonymize names, the folder and collection use the
 * profile's participant code (`tiktok-P-001`) and the handle is only inside the encrypted files.
 * A playlist is no account: its folder carries its own id (`youtube-pl…`), with codes its maker's code
 * and the id of its own source, and never the maker's handle (FR-1006).
 * `archive.txt` uses the download-archive format (`<extractor> <id>`, one stored post per line);
 * the library writes it after each stored post, so it never lists a post that was not saved.
 *
 * Immediately before each store the `capture` decision is evaluated again (no allow audited): if
 * the rules changed during the run, it stops with `POLICY_CHANGED` and one audited deny.
 *
 * Whole channels (R668, R669): a download run drives this capture through `RunHooks` — it is told
 * the fresh list before any download (`onListed`), asked before each video (`beforeItem`: go,
 * pause, stop, or pause for the disk), told each final outcome (`afterItem`), and does each wait
 * itself (`wait`, on the growing schedule of waits.ts). With hooks, a video that could not finish
 * for a reason every later video would share (a full disk, a missing tool, the media helper gone,
 * the rules) is put back, not reported, and the run ends; a second lost connection in a row waits
 * on the same schedule, and 12 hours of them end the run failed (NETWORK_LOST). The listing is
 * treated the same way (a lost connection there waits from the first). Without hooks (the command
 * line, a profile queue) all of this is as before.
 * The platform's lane (R116) is taken per listing and per video, never for a whole run (R669 item
 * 2), so a single link goes ahead while a run waits.
 */
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { editsNotCheckedText } from "@ao/shared";
import {
  ImportBatch,
  ImportOptions,
  applyVerification,
  datedFileName,
  encName,
  eventStamp,
  newId,
  recheckSourceFile,
  sanitizeSegment,
  verifyDraft,
  withCollisionSuffix,
  type Availability,
  type FieldEvidence,
  type MultiText,
  type Provenance,
  type SourceDraft,
  type SourceFile,
} from "@ao/core";
import { captureBasis } from "@ao/core/blank";
import { PolicyDeniedError, ProjectLockedError, isLockedRefusal } from "../repo/errors.js";
import { decryptBytes, foldName, namesIn, readMaybe, sealLine } from "../repo/io.js";
import type { MutateRequest } from "../repo/mutate.js";
import {
  addLocatedDetails,
  appendLibraryEvent,
  authorizeProcessing,
  createSourcePreAuthorized,
  projectDataKey,
  projectPolicy,
  pseudonymCodeFor,
  repoClock,
  repoLibrary,
  repoTz,
  updateSourceRechecked,
} from "../repo/repo.js";
import { creatorKey } from "../repo/pseudonyms.js";
import { WorkerJobError, WorkerToolError, WorkerUnavailableError } from "../worker-client.js";
import { AcknowledgementRequiredError, CaptureCancelledError, noteHeldSecret, plainReason, toolMissingReason } from "./errors.js";
import { nextWaitMs } from "./waits.js";
import type { CaptureCore, CaptureOptions, CaptureOutcome, ItemContext } from "./link-capture.js";
import { addressHeldSecret, classifyUrl, type ClassifiedUrl, type Platform } from "./platforms.js";
import { captionOf, postUrl, profileSnapshot, readEnumeration, type ProfileEntry, type ProfileMeta } from "./profile-snapshot.js";
import { firstLine, stripSnapshot, type CaptureTool } from "./snapshot.js";

export type ProfileContentType = "posts" | "reels" | "videos" | "shorts" | "highlights";

export interface ProfileCaptureOptions extends CaptureOptions {
  /** Only posts from this day on (YYYY-MM-DD). */
  since?: string;
  /** Only posts up to this day (YYYY-MM-DD, inclusive). */
  until?: string;
  /** Which parts of the profile to list (default: the profile's main list). */
  contentTypes?: ProfileContentType[];
  maxItems?: number;
  /** The posts' data without their media. */
  metadataOnly?: boolean;
  /** Also save each new post's comments (third-party personal data; default false). */
  includeComments?: boolean;
  /**
   * Only these posts (by the platform's id), in this order, among those listed, whatever the dates
   * and the maximum (a download run's Resume). Every id is reported: one already stored as a duplicate; one no longer listed is
   * tried by its own address after the listed ones, or, where the list's number of posts is the platform's own, told as failed
   * (`NOT_FOUND_OR_REMOVED`). Not a filter for removed detection.
   */
  onlyIds?: string[];
  /**
   * Those of `onlyIds` whose own date the earlier run could not read (FR-1006): under the date limits they are asked for it
   * now. One that is outside is left out (`onListed` is told); one that still gives no date is told as failed again.
   */
  undatedIds?: string[];
  /** How many of `undatedIds` the person's maximum still has room for: they fill it in their order, those beyond are left out too. */
  undatedRoom?: number;
  /**
   * The run continues an earlier one: only the audited decision changes — `capture.profile.resume`
   * (the researcher's press of Resume downloads) or `capture.profile.continue` (it continued by itself).
   */
  resume?: "researcher" | "continue";
  /**
   * FR-665: the address the run was first given held a user name, a password or a secret parameter that its stored
   * (cleaned) address does not keep — what a download run hands on with the cleaned address (the one boolean it keeps).
   */
  heldSecret?: boolean;
}

export type { ProfileEntry };

export type ProfileRunStatus = "completed" | "paused-rate-limited" | "failed" | "paused" | "stopped" | "paused-disk" | "paused-tool";

/** Why a run waits: the platform asked to slow down, or the connection was lost twice in a row. */
export type RunWaitWhy = "rate-limited" | "connection";

/**
 * How a download run (download-run.ts) follows and steers a profile capture. Each hook runs outside
 * the platform's lane. Without hooks the capture behaves as it always has.
 */
export interface RunHooks {
  /**
   * The posts the run will take, with their lengths, before any download: those not yet in the
   * project or saved only in part (FR-1072), or with `onlyIds` those of its ids that are listed (known ones too). `unread`: the post's own date could not be
   * read. `outside`: those of `undatedIds` that lie outside the date limits or beyond the maximum. `free`: how many posts
   * the maximum left free beside those taken (not with `onlyIds`).
   */
  onListed?(fresh: ListedEntry[], meta: { title: string; outside?: string[]; free?: number }): Promise<void>;
  /** Looked at before each question about a post's date: true ends the run as paused, nothing more is asked. */
  pauseAsked?(): boolean;
  /** Asked before each fresh post (a duplicate too); may throw CaptureCancelledError. */
  beforeItem?(e: ProfileEntry): Promise<"go" | "pause" | "stop" | "pause-disk">;
  /** Told each final outcome, never a post put back. */
  afterItem?(e: ListedEntry, out: CaptureOutcome): Promise<void>;
  /** Told of a post the project knew whose source is gone when its turn comes: it is no longer the run's to take (FR-1072). `asked`: something was asked of the platform for it. */
  leftOut?(e: ListedEntry, asked: boolean): Promise<void>;
  /** Does one wait of the growing schedule; "pause" or "stop" ends the run, the post in hand not reported. */
  wait?(ms: number, why: RunWaitWhy): Promise<"go" | "pause" | "stop">;
}

/** One listing of a profile, channel or playlist: what a capture would take (`listProfile`). */
export interface ProfileListing {
  status: "listed" | "rate-limited" | "failed";
  platform: Platform;
  kind: "channel" | "playlist" | "profile";
  /** The display name, else the handle, else the link's own key. */
  title: string;
  /** In the platform's order, after the date and number limits; `known`: already in the project. */
  entries: Array<ProfileEntry & { listing: string; known: boolean }>;
  /** The platform gave the whole list (of the picture tool: also not limited by date or number). */
  listComplete: boolean;
  errorCode?: string;
  /** The optional tool that was missing, with TOOL_NOT_INSTALLED. */
  tool?: string;
}

export interface ProfileCaptureReport {
  status: ProfileRunStatus;
  /** Undefined only when the run failed before the profile was recorded. */
  profileSourceId?: string;
  /** The run's import batch (every source the run created carries it). */
  batchId?: string;
  /** The enumeration listed the whole profile and the run completed (removed-post detection ran). */
  listComplete: boolean;
  created: number;
  duplicates: number;
  incomplete: number;
  failed: number;
  newlyUnavailable: number;
  /** Posts listed again after being marked unavailable. */
  reappeared: number;
  edited: number;
  /**
   * Known posts whose listed caption looks edited but whose own data could not be fetched to check
   * (the platform refused, or the downloader failed): nothing was stored for them (FR-106).
   */
  editsNotChecked: number;
  items: CaptureOutcome[];
  errorCode?: string;
  reason?: string;
  /** The optional tool that was missing (with `TOOL_NOT_INSTALLED`, Task 48a). */
  tool?: string;
  /** FR-665: the run's fetch failed and its address held a secret the app does not keep (`reason` says so). */
  heldSecret?: true;
}

/** A known post: the listing (tab) it was found in, and what to restore if it disappears and returns. */
export interface KnownPost {
  /** videos, shorts, posts, reels, highlights or playlist. */
  listing: string;
  /** The availability before the post was marked unavailable on the platform. */
  previousAvailability?: Availability;
}

/** `profiles/<platform>-<handle or P-code>/profile.json` (encrypted in encrypted projects). */
export interface ProfileRecord {
  platform: Platform;
  handle: string;
  profileSourceId: string;
  collectionId: string;
  firstCapturedAt: string;
  lastCapturedAt: string;
  knownPostIds: string[];
  /** Per known post (older records have only knownPostIds: the main listing is assumed). */
  knownPosts?: Record<string, KnownPost>;
}

/** One listing (tab) of a profile: its link, its name, and whether it is the profile's main list. */
interface Listing {
  url: string;
  listing: string;
  main: boolean;
}
interface ListingResult {
  listing: Listing;
  docs: unknown[];
  partialCode?: string;
  /** The browser's sign-in was asked for and not used (FR-1032). */
  signInNotUsed?: true;
}
/** `unread`: under a date limit this post's own date could not be read (the code says why): it is told as failed, never saved on a guess. */
export type ListedEntry = ProfileEntry & { listing: string; unread?: string };

const BACKOFF_MS = [60_000, 120_000, 240_000];
const LEGAL_CATEGORY = "social-media";
const CONTENT_TYPES = new Set<ProfileContentType>(["posts", "reels", "videos", "shorts", "highlights"]);
const JOURNAL_PURPOSE = "ao-import-journal";

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();

function validDay(s: string | undefined): boolean {
  if (s === undefined) return true;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.toISOString().slice(0, 10) === s;
}

function invalidOptions(o: ProfileCaptureOptions): boolean {
  if (!validDay(o.since) || !validDay(o.until) || (o.since && o.until && o.since > o.until)) return true;
  if (o.maxItems !== undefined && (!Number.isInteger(o.maxItems) || o.maxItems < 1)) return true;
  if (o.contentTypes !== undefined && (!Array.isArray(o.contentTypes) || o.contentTypes.some((t) => !CONTENT_TYPES.has(t)))) return true;
  if (o.onlyIds !== undefined && (!Array.isArray(o.onlyIds) || o.onlyIds.some((id) => typeof id !== "string" || !id))) return true;
  if (o.resume !== undefined && o.resume !== "researcher" && o.resume !== "continue") return true;
  return false;
}

/** The profile and its posts from every listing (tab), each post once, and the listings that did not come back whole. */
function readListings(results: ListingResult[], c: ClassifiedUrl, tool: CaptureTool) {
  let profile: ProfileMeta | undefined;
  const listed: ListedEntry[] = [];
  const listedIds = new Set<string>();
  /** Listings that did not come back whole: cut short, nested, shorter than the platform's own count, or (Instagram) empty. */
  const incompleteListings = new Set<string>();
  /** Listings whose number of posts the platform itself says (yt-dlp gives the number it got). */
  const counted = new Set<string>();
  /**
   * FR-1035: Instagram does not say how many reels or highlights there are, and the tool says nothing when such a list
   * ends early. By listing, the time of the last post it shows (a pinned one comes first whatever its age, so it is no
   * end): what is older may lie beyond the end of the list, which proves nothing about it. Highlights stand in an order
   * of Instagram's own, which the tool's files do not tell: nothing says that a missing one lies before the end.
   */
  const ends = new Map<string, number>();
  /** Of the same lists, the posts each shows that are not pinned, also those that an earlier list showed already. */
  const unpinned = new Map<string, Set<string>>();
  for (const res of results) {
    const en = readEnumeration(res.docs, c, tool);
    // yt-dlp counts the posts it got, one list at a time (only a playlist's number is YouTube's own): not the profile's number.
    if (tool === "yt-dlp" && c.kind !== "playlist") delete en.profile.posts;
    if (tool === "gallery-dl" && res.listing.main && en.reportedCount !== undefined) counted.add(res.listing.listing);
    if (!profile || (!profile.handle && en.profile.handle)) profile = en.profile;
    const unique = en.entries.filter((e) => !listedIds.has(e.id));
    const reported = res.listing.main ? en.reportedCount : undefined;
    // FR-1035: an empty Instagram list is what the tool also gives, without an error, for a profile it may not see.
    const empty = tool === "gallery-dl" && en.entries.length === 0;
    if (res.partialCode || en.nested || empty || (reported !== undefined && reported > en.places)) {
      incompleteListings.add(res.listing.listing);
    }
    if (tool === "gallery-dl" && reported === undefined) {
      ends.set(res.listing.listing, res.listing.listing === "highlights" ? Infinity : Math.min(...en.entries.filter((e) => !e.pinned).map((e) => e.timestamp ?? Infinity)));
      unpinned.set(res.listing.listing, new Set(en.entries.filter((e) => !e.pinned).map((e) => e.id)));
    }
    for (const e of unique) {
      listedIds.add(e.id);
      listed.push({ ...e, listing: res.listing.listing });
    }
  }
  return { profile: profile ?? { links: [] }, listed, listedIds, incompleteListings, counted, ends, unpinned };
}

/** Instagram's letters for a post are a number that grows with time (a private account's have more behind them). */
function madeBefore(a: string, b: string): boolean {
  const all = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const number = (id: string) => [...id.slice(0, 11)].reduce((n, x) => n * 64n + BigInt(Math.max(0, all.indexOf(x))), 0n);
  return number(a) < number(b);
}

const DAY = 86_400;
/** When a post was made: the moment to judge it by, and the first and the last moment it can be of. */
interface OwnDate {
  at: number;
  from: number;
  to: number;
}
/** A day without a time (its first second, UTC). yt-dlp says that such a day is not always one of UTC: a day of room on both sides. */
const wholeDay = (day: number): OwnDate => ({ at: day + DAY / 2, from: day - DAY, to: day + 2 * DAY });

/** A post's own date in its details: the moment, else the day (YouTube's page often gives no time). */
function ownDate(info: Record<string, unknown>): OwnDate | undefined {
  const { timestamp: t, upload_date: d } = info;
  if (typeof t === "number" && Number.isFinite(t)) return { at: t, from: t, to: t };
  const m = typeof d === "string" ? /^(\d{4})(\d{2})(\d{2})$/.exec(d) : null;
  return m ? wholeDay(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!) / 1000) : undefined;
}

/** When a stored post was made, as its platform said at the capture. */
function madeAt({ source }: SourceFile): OwnDate | undefined {
  const { platformSnapshot } = source.provenance;
  const own = isRecord(platformSnapshot) ? ownDate(platformSnapshot) : undefined;
  return own ?? (/^\d{4}-\d{2}-\d{2}$/.test(source.issued ?? "") ? wholeDay(Date.parse(source.issued!) / 1000) : undefined);
}

/**
 * The first and the last moment a listed post can be of. A rough date ("3 weeks ago") is about the last one: the post can
 * be up to one more of the same unit older. The tool rounds weeks, months and years to the nearest midnight, so "1 week
 * ago" is an age of 6.5 to 7.5 days and "1 month ago" one of 27.5 days or more: the steps between the units lie below that.
 */
export function span(e: Pick<ProfileEntry, "timestamp" | "roughDate">, now: number): { from: number; to: number } | undefined {
  if (e.timestamp === undefined) return undefined;
  if (!e.roughDate) return { from: e.timestamp, to: e.timestamp };
  const age = (now - e.timestamp) / DAY;
  const unit = age < 6 ? 1 : age < 26 ? 7 : age < 360 ? 31 : 366;
  const room = unit < 31 ? 2 : 8;
  return { from: e.timestamp - (unit + room) * DAY, to: e.timestamp + room * DAY };
}

/**
 * A question about a post's date that was refused for a reason that is not the post's own: the listing ends with that
 * reason, as a refused list does. Nothing is taken on a guess.
 */
class DateQuestionRefused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
/** `CANCELLED`: a Stop while a date is asked ends the listing as a Stop while the list is read does. */
const NOT_THE_POSTS_OWN = new Set(["RATE_LIMITED", "NETWORK_LOST", "WORKER_UNAVAILABLE", "TOOL_NOT_INSTALLED", "DISK_FULL", "CANCELLED"]);
/** Codes that can be one post's own or a refusal of everything: after a few in a row a post that did answer is asked again. */
const PERHAPS_EVERY_POST = new Set(["EXTRACTOR_ERROR", "LOGIN_REQUIRED"]);
const REFUSED_IN_A_ROW = 3;
const REFUSED_FROM_THE_START = 10;
/** The most questions of one estimate; what is then undecided is counted. */
const ESTIMATE_QUESTIONS = 60;
/** With a maximum: the most posts without a readable date that are told beside those taken. */
const UNREAD_BESIDE = 20;

/** A listed post's own date: of a post the project has (`stored`), and by one details request to the platform (`asked`). */
export interface PostDates {
  stored(e: ListedEntry): Promise<OwnDate | undefined>;
  asked?(e: ListedEntry): Promise<OwnDate | undefined>;
  /** Why the question about this post brought no date (the worker's code). */
  why(e: ListedEntry): string | undefined;
  /** How many questions brought a date. */
  answers(): number;
  /** No question is left (an estimate). */
  spent(): boolean;
}

/**
 * The place of `limit` in a listing that stands newest first: every post before `lo` is of the limit or newer, every post
 * from `hi` on is older; between them are only posts whose date nothing tells. What the list says decides where it can
 * (`span`), then the dates of the posts the project has, then questions: from the start (or the end) in steps that double,
 * then by halves. A post without an answer decides nothing: its nearest neighbour is asked in its place. `undefined` when
 * two dates that were really read prove that the list is not in order around the place.
 */
async function placeOf(list: ListedEntry[], limit: number, now: number, dates: PostDates, fromStart: boolean): Promise<{ lo: number; hi: number } | undefined> {
  /** `certain`: also with the room of a rough date or a day without a time. */
  const known = new Map<number, { older: boolean; certain: boolean }>();
  const silent = new Set<number>();
  const note = (i: number, d: OwnDate) => known.set(i, { older: d.at < limit, certain: d.to < limit || d.from >= limit });
  for (const [i, e] of list.entries()) {
    const s = span(e, now);
    if (s && (s.to < limit || s.from >= limit)) known.set(i, { older: s.to < limit, certain: true });
    else {
      const d = await dates.stored(e);
      if (d) note(i, d);
    }
  }
  const place = () => {
    let lo = 0;
    let hi = list.length;
    let firstOlder = list.length;
    let lastNewer = -1;
    for (const [i, k] of known) {
      if (k.older) hi = Math.min(hi, i);
      else lo = Math.max(lo, i + 1);
      if (k.certain && k.older) firstOlder = Math.min(firstOlder, i);
      if (k.certain && !k.older) lastNewer = Math.max(lastNewer, i);
    }
    return { lo: Math.min(lo, hi), hi: Math.max(lo, hi), ordered: lastNewer < firstOlder };
  };
  const ask = async (i: number) => {
    const d = await dates.asked?.(list[i]!);
    if (d) note(i, d);
    else silent.add(i);
    return d !== undefined;
  };
  let halving = false;
  for (let step = 1; dates.asked && !dates.spent(); ) {
    const { lo, hi, ordered } = place();
    if (!ordered) return undefined;
    const goal = halving ? (lo + hi) >> 1 : fromStart ? lo + step - 1 : hi - step;
    let next: number | undefined;
    for (let i = lo; i < hi; i++) if (!known.has(i) && !silent.has(i) && (next === undefined || Math.abs(i - goal) < Math.abs(next - goal))) next = i;
    if (next === undefined) break;
    if (!(await ask(next))) continue;
    if (known.get(next)!.older === fromStart) halving = true;
    else step *= 2;
  }
  // The order is looked at once more on both sides: the next post that can say its date (three tries).
  for (const [begin, by] of [[place().lo - 2, -1], [place().hi + 1, 1]] as const) {
    for (let i = begin, tries = 0; list[i] && !known.has(i) && tries < 3 && dates.asked && !dates.spent(); i += by, tries++) if (!silent.has(i) && (await ask(i))) break;
  }
  const { lo, hi, ordered } = place();
  return ordered ? { lo, hi } : undefined;
}

/**
 * The listed posts within the date limits and the maximum. Each post is judged by its own date: the listed one, else the
 * stored one, else the asked one. A list of yt-dlp gives YouTube's dates only roughly ("3 weeks ago") and for Shorts not
 * at all (FR-1006): so that not every post of a channel is asked, the place of each limit is searched for first
 * (`placeOf`, when the listings are `ordered`: newest first), and only the posts between the two places are judged
 * (an estimate only counts them: `each` is false). Where nothing can be asked (the picture tool, a Resume's posts) a post without
 * a date counts as inside, as before. A post that was asked and gave no date is marked `unread`, unless the search showed
 * that its place lies outside: the run tells it as failed with the question's reason and downloads nothing on a guess. What
 * its neighbours are says nothing in a list without an order. Such posts stand beside the maximum, they do not use it up;
 * their number is bounded, but not for a Resume's posts: those the bound would drop would leave the run without a word.
 */
export async function limitEntries(listed: ListedEntry[], opts: ProfileCaptureOptions, dates: PostDates, ordered: boolean, each: boolean, now = Date.now() / 1000) {
  const sinceTs = opts.since ? Date.parse(`${opts.since}T00:00:00Z`) / 1000 : undefined;
  const untilTs = opts.until ? Date.parse(`${opts.until}T00:00:00Z`) / 1000 + DAY : undefined;
  // Any date or number limit: never a whole list.
  const filtered = !!(opts.since || opts.until || opts.maxItems !== undefined);
  const most = opts.maxItems ?? Infinity;
  if (sinceTs === undefined && untilTs === undefined) return { entries: listed.slice(0, most), filtered };
  type Verdict = "in" | "older" | "newer" | "unread";
  const judge = async (e: ListedEntry): Promise<Verdict> => {
    const s = span(e, now);
    if (s && sinceTs !== undefined && s.to < sinceTs) return "older";
    if (s && untilTs !== undefined && s.from >= untilTs) return "newer";
    if (s && (sinceTs === undefined || s.from >= sinceTs) && (untilTs === undefined || s.to < untilTs)) return "in";
    const d = (await dates.stored(e)) ?? (await dates.asked?.(e));
    if (d) return sinceTs !== undefined && d.at < sinceTs ? "older" : untilTs !== undefined && d.at >= untilTs ? "newer" : "in";
    // Nothing could be asked (any more): counted.
    return dates.asked && (dates.why(e) !== undefined || !dates.spent()) ? "unread" : "in";
  };
  const entries: ListedEntry[] = [];
  let taken = 0;
  let unread = 0;
  const enough = () => taken >= most || (opts.maxItems !== undefined && !opts.onlyIds && unread >= Math.max(UNREAD_BESIDE, most)); // no question beyond
  // Without an order the posts are judged as they stand (a Resume's, too, that no list shows any more).
  const lists = ordered ? [...new Set(listed.map((e) => e.listing))].map((l) => listed.filter((e) => e.listing === l)) : [listed];
  for (const list of lists) {
    if (enough()) break;
    // Which posts can be inside at all: between the places of the two limits. Each of them is then judged by its own date.
    let among = list;
    let searched = false;
    if (ordered && list.some((e) => e.timestamp === undefined || e.roughDate)) {
      const from = untilTs === undefined ? { lo: 0 } : await placeOf(list, untilTs, now, dates, false);
      const to = from && (sinceTs === undefined ? { hi: list.length } : await placeOf(list, sinceTs, now, dates, true));
      if (from && to) {
        among = list.slice(from.lo, Math.max(from.lo, to.hi));
        searched = true;
      }
    }
    // A capture judges each post it takes by its own date (`each`); an estimate counts the posts between the two places.
    for (const e of among) {
      if (enough()) break;
      const v = searched && !each ? "in" : await judge(e);
      if (v === "in") {
        taken++;
        entries.push(e);
      } else if (v === "unread") {
        unread++;
        entries.push({ ...e, unread: dates.why(e) ?? "EXTRACTOR_ERROR" });
      }
    }
  }
  return { entries, filtered };
}

/** The account behind the link: the profile itself, or a playlist's maker. */
function accountOf(c: ClassifiedUrl, profile: ProfileMeta): { name?: string; handle?: string } {
  if (c.kind === "playlist") return profile.owner ?? {};
  const handle = c.handle ?? profile.handle;
  return { ...(profile.displayName ? { name: profile.displayName } : {}), ...(handle ? { handle } : {}) };
}

/** The one creator a profile's own source carries (`createProfileSource`): the account's name and handle. */
function profileCreator(c: ClassifiedUrl, profile: ProfileMeta): SourceDraft["creators"][number] {
  const { name, handle } = accountOf(c, profile);
  return { ...(name ? { literal: name } : {}), role: c.platform === "youtube" ? "channel" : "uploader", ...(handle ? { handle } : {}) };
}

/** The part of a profile link that names it when no handle is in the link (channel id, playlist id). */
function linkKey(c: ClassifiedUrl): string {
  if (c.handle) return c.handle;
  const u = new URL(c.canonicalUrl);
  return u.searchParams.get("list") ?? u.pathname.split("/").filter(Boolean).at(-1) ?? "profile";
}

/**
 * The listings to enumerate. YouTube channels are listed through their tabs (`/videos`, and
 * `/shorts` when chosen): the bare channel lists its tabs, not posts.
 */
function listingsFor(c: ClassifiedUrl, types: ProfileContentType[] | undefined): Listing[] {
  if (c.kind === "playlist") return [{ url: c.canonicalUrl, listing: "playlist", main: true }];
  const base = c.canonicalUrl.replace(/\/+$/, "");
  const wanted = types?.length ? types : [c.platform === "instagram" ? "posts" : "videos"];
  const out = new Map<string, Listing>();
  for (const t of wanted) {
    if (c.platform === "youtube") {
      const l = t === "shorts" ? "shorts" : "videos";
      out.set(l, { url: `${base}/${l}`, listing: l, main: l === "videos" });
    } else if (c.platform === "instagram") {
      const l = t === "reels" ? "reels" : t === "highlights" ? "highlights" : "posts";
      out.set(l, { url: l === "posts" ? `${base}/` : `${base}/${l}/`, listing: l, main: l === "posts" });
    } else out.set("videos", { url: base, listing: "videos", main: true });
  }
  return [...out.values()];
}

const ymd = (s: string) => s.replaceAll("-", "");

/** The extractor name of the download-archive format. */
const archiveLine = (platform: Platform, id: string) => `${platform} ${id}`;

/** The dates that questions brought, of each open library: in memory only. */
const answeredDates = new WeakMap<object, Map<string, OwnDate>>();

/** The listing of a post that a Resume took by its own address, because no list showed it: absence from a list says nothing of it. */
const NOT_LISTED = "not-listed";

export function createProfileCapture(core: CaptureCore) {
  const { repo, worker } = core;

  function failedReport(code: string, extra: Partial<ProfileCaptureReport> = {}): ProfileCaptureReport {
    return {
      status: "failed",
      listComplete: false,
      created: 0,
      duplicates: 0,
      incomplete: 0,
      failed: 0,
      newlyUnavailable: 0,
      reappeared: 0,
      edited: 0,
      editsNotChecked: 0,
      items: [],
      ...extra,
      errorCode: code,
      reason: plainReason(code),
    };
  }

  async function readProjectFile(projectId: string, rel: string): Promise<string | undefined> {
    const root = repoLibrary(repo).root;
    const key = projectDataKey(repo, projectId);
    const raw = await readMaybe(join(root, ...(key ? encName(rel) : rel).split("/")));
    if (!raw) return undefined;
    if (!key) return raw.toString("utf8");
    return (await decryptBytes((id) => (id === key.keyId ? key.key : undefined), raw)).toString("utf8");
  }

  async function captureProfile(
    projectId: string,
    profileUrl: string,
    opts: ProfileCaptureOptions,
    onProgress?: (done: number, total: number, outcome: CaptureOutcome) => void,
    control?: { cancelled?: () => boolean; signal?: AbortSignal; hooks?: RunHooks; listStop?: AbortSignal },
  ): Promise<ProfileCaptureReport> {
    // FR-665: a run whose fetch failed says when its address held a secret the app does not keep.
    return noteHeldSecret(await captureProfileRun(projectId, profileUrl, opts, onProgress, control), opts.heldSecret === true || addressHeldSecret(profileUrl));
  }

  async function captureProfileRun(
    projectId: string,
    profileUrl: string,
    opts: ProfileCaptureOptions,
    onProgress?: (done: number, total: number, outcome: CaptureOutcome) => void,
    control?: { cancelled?: () => boolean; signal?: AbortSignal; hooks?: RunHooks; listStop?: AbortSignal },
  ): Promise<ProfileCaptureReport> {
    if (opts.cookiesFromBrowser && !core.acknowledged(projectId)) throw new AcknowledgementRequiredError(projectId);
    const c = classifyUrl(profileUrl);
    if ((c.kind !== "profile" && c.kind !== "playlist") || c.platform === "other") return failedReport("UNSUPPORTED_URL");
    if (invalidOptions(opts)) return failedReport("INVALID_OPTIONS");
    // R669 item 2: the platform's lane is taken per listing and per video inside the run, not for the run.
    return run(projectId, c, opts, onProgress, control?.cancelled, control?.signal, control?.hooks, control?.listStop);
  }

  /**
   * The dates of listed posts, for the date limits. A list of the picture tool carries its dates, and is cut as before:
   * nothing is looked up. An answer is kept in memory as long as the library is open (a post's date does not change): a
   * wait, a pause and the estimate cost no second question. `allowed` is called before each question and throws when no
   * more may be asked (the run was ended, the project's rules changed).
   */
  const postDates = (projectId: string, platform: Platform, tool: CaptureTool, opts: ProfileCaptureOptions, allowed: () => Promise<unknown>, signal?: AbortSignal, most = Infinity): PostDates => {
    const refusals = new Map<string, string>();
    let questions = 0;
    let answers = 0;
    let inARow = 0;
    let didAnswer: ListedEntry | undefined;
    /** A post that answered before these questions (in memory, or stored): it can tell too whether everything is refused. */
    let answeredBefore: ListedEntry | undefined;
    const rest = { why: (e: ListedEntry) => refusals.get(e.id), answers: () => answers, spent: () => questions >= most };
    if (tool !== "yt-dlp") return { stored: async () => undefined, ...rest };
    const kept = answeredDates.get(repo) ?? answeredDates.set(repo, new Map()).get(repo)!;
    const own = new Map<string, OwnDate | undefined>();
    const question = async (e: ListedEntry): Promise<{ date?: OwnDate; code?: string }> => {
      questions++;
      let code: string | undefined;
      const info = await core.inLane(platform, async () => {
        await allowed();
        return core.fetchMetadata(projectId, classifyUrl(e.url), { transcribe: false, ...(opts.cookiesFromBrowser ? { cookiesFromBrowser: opts.cookiesFromBrowser } : {}) }, signal, (why) => {
          code = why;
        });
      });
      if (code !== undefined && NOT_THE_POSTS_OWN.has(code)) throw new DateQuestionRefused(code);
      const date = info && ownDate(info);
      return { ...(date ? { date } : {}), ...(code !== undefined ? { code } : {}) };
    };
    return {
      ...rest,
      stored: async (e) => {
        if (!own.has(e.id)) {
          const sid = await core.findExisting(projectId, platform, e.id);
          own.set(e.id, sid ? madeAt(await repo.getSource(projectId, sid)) : undefined);
        }
        const date = own.get(e.id);
        if (date) answeredBefore ??= e;
        return date;
      },
      asked: async (e) => {
        const key = `${projectId} ${platform} ${e.id}`;
        const before = kept.get(key);
        if (before) {
          answeredBefore ??= e;
          return before;
        }
        if (refusals.has(e.id) || questions >= most) return undefined;
        const { date, code } = await question(e);
        if (date) {
          kept.set(key, date);
          answers++;
          inARow = 0;
          didAnswer = e;
          return date;
        }
        refusals.set(e.id, code ?? "EXTRACTOR_ERROR");
        inARow = code !== undefined && PERHAPS_EVERY_POST.has(code) ? inARow + 1 : 0;
        // A Resume asks only posts that gave no date before: their refusals say nothing of the others, whose downloads show it.
        // And no known post is asked again beyond the last question.
        if (!opts.onlyIds && questions < most && inARow >= (didAnswer ? REFUSED_IN_A_ROW : REFUSED_FROM_THE_START)) {
          // One post's own trouble, or everything refused? A post that answered before tells (also by an answer of another kind,
          // such as that it is gone by now).
          const known = didAnswer ?? answeredBefore;
          const again = known && (await question(known));
          if (!again || (!again.date && PERHAPS_EVERY_POST.has(again.code ?? ""))) throw new DateQuestionRefused(code!);
          didAnswer = known;
          inARow = 0;
        }
        return undefined;
      },
    };
  };
  /** A YouTube channel's tabs stand newest first; a playlist stands as its maker put it, and TikTok puts pinned posts first. */
  const orderedListing = (c: ClassifiedUrl) => c.platform === "youtube" && c.kind !== "playlist";

  /** One enumeration of a profile link (no waits, nothing stored): what a capture would take. */
  async function listProfile(projectId: string, url: string, opts: ProfileCaptureOptions, signal?: AbortSignal): Promise<ProfileListing> {
    if (opts.cookiesFromBrowser && !core.acknowledged(projectId)) throw new AcknowledgementRequiredError(projectId);
    const c = classifyUrl(url);
    const kind: ProfileListing["kind"] = c.kind === "playlist" ? "playlist" : c.platform === "youtube" ? "channel" : "profile";
    const none = { platform: c.platform, kind, entries: [], listComplete: false };
    if ((c.kind !== "profile" && c.kind !== "playlist") || c.platform === "other") return { status: "failed", ...none, title: c.handle ?? "", errorCode: "UNSUPPORTED_URL" };
    if (invalidOptions(opts)) return { status: "failed", ...none, title: linkKey(c), errorCode: "INVALID_OPTIONS" };
    const platform = c.platform;
    // The project's rules are asked before the platform is (no allow audited: the capture audits its
    // own decision when it starts; a deny is audited and thrown as PolicyDeniedError).
    await authorizeProcessing(repo, projectId, { action: "capture", capture: { method: "downloader", platform } }, { op: "capture.profile.list" });
    const tool: CaptureTool = platform === "instagram" ? "gallery-dl" : "yt-dlp";
    const r = await core.inLane(platform, () => enumerate(projectId, c, opts, tool, signal));
    if (r.error === "RATE_LIMITED" || r.results.some((x) => x.partialCode === "RATE_LIMITED")) return { status: "rate-limited", ...none, title: linkKey(c), errorCode: "RATE_LIMITED" };
    if (r.error) return { status: "failed", ...none, title: linkKey(c), errorCode: r.error, ...(r.error === "TOOL_NOT_INSTALLED" && r.tool ? { tool: r.tool } : {}) };
    const { profile, listed, incompleteListings } = readListings(r.results, c, tool);
    const allowed = () => authorizeProcessing(repo, projectId, { action: "capture", capture: { method: "downloader", platform } }, { op: "capture.profile.list" });
    let limited: Awaited<ReturnType<typeof limitEntries>>;
    try {
      limited = await limitEntries(listed, opts, postDates(projectId, platform, tool, opts, allowed, signal, ESTIMATE_QUESTIONS), orderedListing(c), false);
    } catch (err) {
      if (!(err instanceof DateQuestionRefused)) throw err;
      return { status: err.code === "RATE_LIMITED" ? "rate-limited" : "failed", ...none, title: linkKey(c), errorCode: err.code };
    }
    const { filtered } = limited;
    // Never more than the person's maximum: posts without a readable date stand beside it, and are counted only while there is room.
    let room = (opts.maxItems ?? Infinity) - limited.entries.filter((e) => !e.unread).length;
    const entries = limited.entries.filter((e) => !e.unread || room-- > 0);
    // Cut short by the platform, not by the person's own limits. yt-dlp is asked to stop at the maximum when no date is set; a
    // playlist's number is then larger without any fault. (The picture tool: any limit counts, as before.)
    const askedToStop = opts.maxItems !== undefined && !opts.since && !opts.until;
    const cut = tool === "yt-dlp" ? r.results.some((x) => x.partialCode) || (!askedToStop && incompleteListings.size > 0) : filtered || incompleteListings.size > 0;
    const out: ProfileListing["entries"] = [];
    for (const e of entries) out.push({ ...e, known: (await core.findExisting(projectId, platform, e.id)) !== undefined });
    return {
      status: "listed",
      platform,
      kind,
      title: profile.displayName ?? c.handle ?? profile.handle ?? linkKey(c),
      entries: out,
      listComplete: !cut,
    };
  }

  async function run(
    projectId: string,
    c: ClassifiedUrl,
    opts: ProfileCaptureOptions,
    onProgress?: (done: number, total: number, outcome: CaptureOutcome) => void,
    isCancelled: () => boolean = () => false,
    signal?: AbortSignal,
    hooks?: RunHooks,
    /** A download run's own Stop (Ruling R837 (4)): ends a listing at once, as a cut does at the worker; the run ends stopped. */
    listStop?: AbortSignal,
  ): Promise<ProfileCaptureReport> {
    /** Ended from outside (Task 63 I3): nothing more is stored, the run ends here (its batch stays as an interrupted one). */
    const check = () => {
      if (isCancelled()) throw new CaptureCancelledError();
    };
    const platform = c.platform;
    const cookies = !!opts.cookiesFromBrowser;
    const includeComments = opts.includeComments === true;
    const tool: CaptureTool = platform === "instagram" ? "gallery-dl" : "yt-dlp";
    const root = repoLibrary(repo).root;

    // 1. Policy, before anything is downloaded: one audited capture decision for the whole run (a
    //    Resume, or a continuation by itself, is its own decision with the rules asked again, R668).
    const decisionOp = opts.resume === "researcher" ? "capture.profile.resume" : opts.resume === "continue" ? "capture.profile.continue" : "capture.profile";
    const resumed = opts.resume === "researcher" ? { resume: true } : opts.resume === "continue" ? { continued: true } : {};
    await authorizeProcessing(
      repo,
      projectId,
      { action: "capture", capture: { method: "downloader", platform } },
      { op: decisionOp, auditAllow: { details: { platform, cookies, comments: includeComments, ...resumed } } },
    );
    const policy = await projectPolicy(repo, projectId);
    const identifiable = policy?.identifiability.containsIdentifiable ?? true;
    const legalBasis = captureBasis(opts.legalBasis) ?? captureBasis(policy?.consent.defaultLegalBasis?.[LEGAL_CATEGORY]);
    const storeCheck = async (ident: boolean, op: string): Promise<boolean> => {
      try {
        await authorizeProcessing(repo, projectId, { action: "store", store: { identifiable: ident, hasLocation: false, ...(legalBasis ? { legalBasis } : {}) } }, { op });
        return true;
      } catch (err) {
        if (err instanceof PolicyDeniedError && ident && policy?.consent.requireLegalBasis && !legalBasis) return false;
        throw err;
      }
    };
    if (!(await storeCheck(identifiable, "capture.profile"))) return failedReport("LEGAL_BASIS_REQUIRED");
    // Comments are third-party personal data: they always need a legal basis, and identifiable
    // storage must be allowed, before any download.
    if (includeComments && !legalBasis) return failedReport("LEGAL_BASIS_REQUIRED");
    if (includeComments && !(await storeCheck(true, "capture.profile.comments"))) return failedReport("LEGAL_BASIS_REQUIRED");
    const pseudonymize = !!policy?.identifiability.pseudonymizeFileNames && identifiable;
    const storeReq: MutateRequest = { action: "store", store: { identifiable, hasLocation: false, ...(legalBasis ? { legalBasis } : {}) } };
    const anyIdentifiable = identifiable || includeComments;

    const report: ProfileCaptureReport = {
      status: "completed",
      listComplete: false,
      created: 0,
      duplicates: 0,
      incomplete: 0,
      failed: 0,
      newlyUnavailable: 0,
      reappeared: 0,
      edited: 0,
      editsNotChecked: 0,
      items: [],
    };
    /** Hooks given: a download run (the waits, the stops and the errors that put a video back are its). */
    const hooked = hooks !== undefined;
    let attempt = 0;
    let waitedMs = 0;
    /**
     * One wait before the next attempt: without `hooks.wait` the old 60/120/240 s (core.sleep), with
     * it the growing schedule through the hook. "give-up" when the waits are used up (the run pauses).
     */
    const backOff = async (why: RunWaitWhy): Promise<"go" | "pause" | "stop" | "give-up"> => {
      if (!hooks?.wait) {
        if (attempt >= BACKOFF_MS.length) return "give-up";
        await core.sleep(BACKOFF_MS[attempt++]!);
        return "go";
      }
      const ms = nextWaitMs(attempt, waitedMs);
      if (ms === undefined) return "give-up";
      attempt++;
      waitedMs += ms;
      return hooks.wait(ms, why);
    };
    const resetWaits = () => {
      attempt = 0;
      waitedMs = 0;
    };
    const pause = () => Object.assign(report, { status: "paused-rate-limited" as const, reason: plainReason(hooks?.wait ? "RATE_LIMITED_GAVE_UP" : "RATE_LIMITED_PAUSED") });
    const policyChanged = () => Object.assign(report, { status: "failed" as const, errorCode: "POLICY_CHANGED", reason: plainReason("POLICY_CHANGED_RUN") });
    /** The run's own Pause or Stop (asked before a video, or answered to a wait). */
    const endAs = (a: "pause" | "stop") =>
      Object.assign(report, a === "pause" ? { status: "paused" as const, reason: plainReason("RUN_PAUSED") } : { status: "stopped" as const, reason: plainReason("RUN_STOPPED") });
    /**
     * The waits are used up: a slow-down pauses as before; 12 hours of lost connections end the run
     * failed with NETWORK_LOST, so the screen says why and still offers Resume downloads (R674 D1).
     */
    const gaveUp = (why: RunWaitWhy) =>
      why === "rate-limited" ? pause() : Object.assign(report, { status: "failed" as const, errorCode: "NETWORK_LOST", reason: plainReason("NETWORK_LOST_GAVE_UP") });

    /** The run's end for a post whose failure every later post would share; false for an ordinary failure. */
    const putBack = (out: CaptureOutcome): boolean => {
      const code = out.errorCode;
      if (code === "DISK_FULL") Object.assign(report, { status: "paused-disk" as const, errorCode: code, reason: plainReason("DISK_FULL") });
      // (Only the picture posts of a TikTok profile need the picture tool: without it those fail, and the videos go on, FR-1027.)
      else if (code === "TOOL_NOT_INSTALLED" && (out.tool !== "image-downloader" || tool === "gallery-dl")) Object.assign(report, { status: "paused-tool" as const, errorCode: code, reason: out.reason ?? toolMissingReason(out.tool), ...(out.tool ? { tool: out.tool } : {}) });
      else if (code === "WORKER_UNAVAILABLE") Object.assign(report, { status: "failed" as const, errorCode: code, reason: plainReason(code) });
      else if (code === "POLICY_DENIED") Object.assign(report, { status: "failed" as const, errorCode: code, reason: out.reason ?? plainReason(code) });
      else return false;
      return true;
    };

    // 2. Enumerate each listing (tab).
    let results: ListingResult[] = [];
    let read: ReturnType<typeof readListings> | undefined;
    let limited: Awaited<ReturnType<typeof limitEntries>> | undefined;
    let toolVersion = "unknown";
    const listSignal = listStop ? (signal ? AbortSignal.any([signal, listStop]) : listStop) : signal;
    const dates = postDates(
      projectId,
      platform,
      tool,
      opts,
      async () => {
        check();
        if (hooks?.pauseAsked?.()) throw new DateQuestionRefused("RUN_PAUSED");
        if (!(await core.stillAllowed(projectId, platform))) throw new DateQuestionRefused("POLICY_CHANGED");
      },
      listSignal,
    );
    /** A Resume's posts whose date no run could read (`undatedIds`), as judged now; one that is missing here lies outside, or beyond the maximum. */
    const { asked: _asked, ...unasked } = dates;
    let undated = new Map<string, ListedEntry>();
    let outside: string[] = [];
    /** The list in hand while the questions about dates wait: it is not asked for again, and no answer is lost. */
    let inHand: Awaited<ReturnType<typeof enumerate>> | undefined;
    let answersBefore = 0;
    for (;;) {
      let r = inHand ?? (await core.inLane(platform, () => enumerate(projectId, c, opts, tool, listSignal)));
      inHand = undefined;
      // The date limits belong to the listing: a refused question about a post's date ends it as a refused list ends.
      if (!r.error && !r.results.some((x) => x.partialCode === "RATE_LIMITED")) {
        try {
          read = readListings(r.results, c, tool);
          // A Resume takes its posts from the whole list (R677): nothing is asked, but for those whose date was never read.
          limited = await limitEntries(read.listed, opts, opts.onlyIds ? unasked : dates, orderedListing(c), true);
          if (opts.onlyIds && opts.undatedIds?.length) {
            const { listed: all, profile: p } = read;
            // The maximum cuts these alone, at what the posts with a known date left free.
            const { maxItems: _most, undatedRoom: room, ...rest } = opts;
            const limits = { ...rest, ...(room !== undefined ? { maxItems: room } : {}) };
            const again = opts.undatedIds
              .map((id): ListedEntry => all.find((e) => e.id === id) ?? { id, url: postUrl(platform, id, c.handle ?? p.handle) ?? "", raw: {}, listing: NOT_LISTED })
              .filter((e) => e.url);
            undated = new Map((await limitEntries(again, limits, dates, false, true)).entries.map((e) => [e.id, e]));
            outside = again.map((e) => e.id).filter((id) => !undated.has(id));
          }
        } catch (err) {
          if (!(err instanceof DateQuestionRefused)) throw err;
          inHand = r;
          // Dates came since the last wait: the waits start again, as after a saved video.
          if (dates.answers() > answersBefore) resetWaits();
          answersBefore = dates.answers();
          r = { ...r, results: [], error: err.code };
        }
      }
      // The run's own Stop asked while the list was read (not a cut): the run ends stopped, nothing stored (R837 (4)).
      if (listStop?.aborted && !isCancelled()) {
        endAs("stop");
        return audited(projectId, platform, report);
      }
      // Rate limited, even part-way through a list: wait and list again, or pause (not once ended, N7).
      // With hooks, a listing that lost its connection waits on the same schedule, from the first
      // failure (there is no video of its own to fail first, R674 C1).
      const why: RunWaitWhy | undefined =
        r.error === "RATE_LIMITED" || r.results.some((x) => x.partialCode === "RATE_LIMITED") ? "rate-limited" : hooked && r.error === "NETWORK_LOST" ? "connection" : undefined;
      if (why) {
        check();
        const a = await backOff(why);
        if (a === "go") {
          check();
          continue;
        }
        check();
        if (a === "give-up") gaveUp(why);
        else endAs(a);
        return audited(projectId, platform, report);
      }
      // The run's own Pause between two questions: the answers stay in memory, a Resume asks only the others.
      if (r.error === "RUN_PAUSED") {
        endAs("pause");
        return audited(projectId, platform, report);
      }
      // The rules changed while dates were asked: nothing more is asked, nothing stored.
      if (r.error === "POLICY_CHANGED") return audited(projectId, platform, policyChanged());
      // With hooks, a full disk or a missing tool at the listing ends the run as it would at a video.
      if (r.error && hooked && putBack({ url: c.canonicalUrl, status: "failed", errorCode: r.error, ...(r.tool ? { tool: r.tool } : {}) })) {
        return audited(projectId, platform, report);
      }
      if (r.error) {
        // A missing tool is named, with how to get it (R126).
        const missing = r.error === "TOOL_NOT_INSTALLED" && r.tool ? { tool: r.tool } : undefined;
        return audited(projectId, platform, missing ? { ...failedReport(r.error), ...missing, reason: toolMissingReason(missing.tool) } : failedReport(r.error));
      }
      ({ results, toolVersion } = r);
      // Listed: the 12 hours start again for the videos, as after a successful video.
      if (hooked) resetWaits();
      break;
    }
    const { profile, listedIds, incompleteListings, listed, counted, ends, unpinned } = read!;
    const { entries, filtered } = limited!;

    // 3. Batch record first, then the profile: record, source, collection, snapshot.
    check();
    if (!(await core.stillAllowed(projectId, platform))) return audited(projectId, platform, policyChanged());
    const isPlaylist = c.kind === "playlist";
    const handle = c.handle ?? profile.handle;
    const label = handle ?? (isPlaylist ? profile.displayName : undefined) ?? linkKey(c);
    // R437 b: the participant is looked up by ONE key, the one `assignCodes` will look up for the
    // creator the profile's own source carries (`creatorKey`: its handle as written, else its display
    // name) — never the handle without its "@", which is another person (R403 b). So the profile's
    // folder, its collection and its source belong to one record.
    const ownKey = creatorKey(profileCreator(c, profile));
    const names = ownKey ? [ownKey] : [];
    const projectRel = repo.getProject(projectId).folder;
    const fold = platform === "youtube" || platform === "tiktok";
    const folderOf = (name: string, isCode: boolean) => {
      const bare = name.replace(/^@+/, "");
      return `${platform}-${sanitizeSegment(fold && !isCode ? bare.toLowerCase() : bare, 100)}`;
    };
    // With codes, a playlist's folder stands beside its maker's, told apart by the id of its own source (the playlist's own id
    // would lead to its maker).
    const codedFolder = (code: string | undefined, sourceId: string | undefined) => {
      if (!isPlaylist) return code ? folderOf(code, true) : undefined;
      return sourceId ? `${code ? folderOf(code, true) : platform}-${sourceId}` : undefined;
    };
    /** The folders of profiles of this platform that are there, by name. */
    const foldersThere = async () =>
      (
        await fsp.readdir(join(root, ...projectRel.split("/"), "profiles")).catch((err: NodeJS.ErrnoException) => {
          if (err.code === "ENOENT") return [] as string[];
          throw err;
        })
      )
        .filter((n) => n.startsWith(`${platform}-`))
        .sort();
    // FR-1161: a channel's address that holds no handle (`/channel/<id>`, `/c/<name>`, `/user/<name>`) names the channel
    // whatever its handle is today, so its own source is looked up by the address first, with and without codes; a playlist's
    // only with codes, as before (FR-1006: without codes its folder is named after its own id).
    let profileSourceId = (isPlaylist ? pseudonymize : c.handle === undefined) ? await findProfileSource(projectId, c) : undefined;
    // A playlist or such a channel that is here already keeps its folder and its code (a playlist: its maker's), whatever
    // YouTube says of the handle now (another one, another participant's, or nobody).
    let ownFolder: string | undefined;
    if (profileSourceId && pseudonymize) {
      const id = profileSourceId;
      const key = (await repo.getSource(projectId, id)).source.creators.map(creatorKey).find(Boolean);
      // A playlist takes its source's key in place of the maker's of today (FR-1006). A channel puts it first and keeps
      // today's key behind it: a creator changed by hand has no code (codes are given when a source is first written).
      if (key && isPlaylist) names.splice(0, 1, key);
      else if (key && key !== names[0]) names.unshift(key);
      // A playlist's folder ends in the id of its source; a channel's is its code alone (`codedFolder`).
      if (isPlaylist) ownFolder = (await foldersThere()).find((n) => n.endsWith(`-${id}`));
    }
    let code = pseudonymize ? await pseudonymCodeFor(repo, projectId, names) : undefined;
    let folderName = pseudonymize ? (ownFolder ?? codedFolder(code, profileSourceId)) : folderOf(handle ?? linkKey(c), false);
    /**
     * The folder's record, when it is this link's. A build before FR-1006 filed a playlist under its maker's name: such a
     * record belongs to the playlist's source, not to the maker's channel. (Two addresses of one channel share a record.)
     */
    const readRecord = async (folder: string): Promise<ProfileRecord | undefined> => {
      const text = await readProjectFile(projectId, `${projectRel}/profiles/${folder}/profile.json`);
      if (!text) return undefined;
      const r = JSON.parse(text) as ProfileRecord;
      if (!repo.listSourceIds(projectId).includes(r.profileSourceId)) return r;
      const was = classifyUrl((await repo.getSource(projectId, r.profileSourceId)).source.identifiers.url ?? "");
      return (was.kind === "playlist") === isPlaylist && (!isPlaylist || was.canonicalUrl === c.canonicalUrl) ? r : undefined;
    };
    let record = folderName ? await readRecord(folderName) : undefined;
    // FR-1161, without codes: the folder is named after the handle of the day it was made. When the folder under today's
    // handle does not hold this source's record (there is none, or it is another channel's), the folder whose record names
    // this source is the channel's: of several (a library already doubled) the one captured last, then the first by name.
    // Nothing is renamed, joined or deleted. A run that finds its record under today's handle reads no other folder's.
    if (profileSourceId && !pseudonymize && record?.profileSourceId !== profileSourceId) {
      let own: { folder: string; at: string } | undefined;
      for (const folder of await foldersThere()) {
        if (folder === folderName) continue;
        let r: Partial<ProfileRecord> | undefined;
        try {
          const text = await readProjectFile(projectId, `${projectRel}/profiles/${folder}/profile.json`);
          r = text ? (JSON.parse(text) as Partial<ProfileRecord> | null) ?? undefined : undefined;
        } catch {
          continue; // not a record that can be read: it names nobody
        }
        if (r?.profileSourceId !== profileSourceId) continue;
        const at = typeof r.lastCapturedAt === "string" ? r.lastCapturedAt : "";
        if (!own || at > own.at) own = { folder, at };
      }
      const kept = own && (await readRecord(own.folder));
      if (own && kept) {
        folderName = own.folder;
        record = kept;
      }
    }
    const at = repoClock(repo)().toISOString(); // the repository's clock, as every other capture reads it (FR-807)
    const batchId = newId();
    report.batchId = batchId;
    const createdSourceIds: string[] = [];
    const createdCollectionIds: string[] = [];
    const mode = anyIdentifiable ? 0o600 : undefined;
    let needsReview = 0;
    /** Of `report.incomplete`: posts that were here in part before this run, and still are (FR-1072). */
    let stillInPart = 0;
    const importsAbs = join(root, ...projectRel.split("/"), "imports");
    const numbers = [...(await namesIn(importsAbs))].map((n) => /^batch-(\d+)$/.exec(n)?.[1]).filter((n): n is string => !!n).map(Number);
    const number = Math.max(0, ...numbers) + 1;
    const batchRel = `${projectRel}/imports/batch-${String(number).padStart(4, "0")}`;

    /** Writes files under the project in one governed change; returns the names used. */
    const save = (files: Array<{ rel: string; data: string; dated?: boolean }>, journal?: Record<string, unknown>) =>
      repo.mutate(
        projectId,
        storeReq,
        async (tx) => {
          const out: string[] = [];
          for (const f of files) {
            const slash = f.rel.lastIndexOf("/");
            const dir = f.rel.slice(0, slash);
            let name = f.rel.slice(slash + 1);
            if (tx.encrypted) name = encName(name);
            await tx.mkdir(dir);
            if (f.dated) {
              const taken = await namesIn(join(root, ...dir.split("/")));
              name = withCollisionSuffix(name, (n) => taken.has(foldName(n)));
            }
            await tx.writeFile(`${dir}/${name}`, f.data, { encrypt: tx.encrypted, ...(mode ? { mode } : {}) });
            out.push(`${dir}/${name}`);
          }
          if (journal) {
            const json = JSON.stringify(journal);
            const line = tx.encrypted ? sealLine(tx.key().key, tx.key().keyId, projectId, json, JOURNAL_PURPOSE) : json;
            await tx.appendLine(`${batchRel}/journal.jsonl`, line, mode ? { mode } : {});
          }
          return out;
        },
        { op: "capture.profile.files" },
      );
    const batchFile = (state: "running" | "finished" | "paused" | "failed", finishedAt?: string) => ({
      rel: `${batchRel}/batch.json`,
      data: JSON.stringify(
        {
          ...ImportBatch.parse({
            id: batchId,
            projectId,
            number,
            // The folder is known once the profile is (a new pseudonymized profile gets its code first).
            source: { kind: "profile-capture", location: `profiles/${folderName ?? `${platform}-(new profile)`}` },
            options: ImportOptions.parse({ transcribe: opts.transcribe === true, ocr: false }),
            startedAt: at,
            ...(finishedAt ? { finishedAt } : {}),
            // A post saved only in part is a created source (counted again in countsDetail), not a failure.
            counts: { created: report.created + report.incomplete - stillInPart, merged: 0, skipped: report.duplicates, failed: report.failed, needsReview },
          }),
          state,
          countsDetail: { createdIncomplete: report.incomplete - stillInPart },
          createdSourceIds,
          createdCollectionIds,
        },
        null,
        2,
      ),
    });
    // Written before anything is created, so an interrupted run still has its batch record.
    await save([batchFile("running")]);

    if (record && repo.listSourceIds(projectId).includes(record.profileSourceId)) profileSourceId = record.profileSourceId;
    // No record (first run, or interrupted before it was written): the profile source may exist already.
    profileSourceId ??= await findProfileSource(projectId, c);
    const snapshot = profileSnapshot(platform, profile, at, [root]);
    if (!profileSourceId) {
      profileSourceId = await createProfileSource(projectId, c, profile, snapshot, { tool, toolVersion, batchId, identifiable, legalBasis, cookies: cookies && !results.some((x) => x.signInNotUsed), at });
      createdSourceIds.push(profileSourceId);
      await save([batchFile("running")]);
    }
    report.profileSourceId = profileSourceId;
    if (pseudonymize) {
      code ??= await pseudonymCodeFor(repo, projectId, names);
      folderName ??= codedFolder(code, profileSourceId);
      // Fail closed: never fall back to the handle in a name.
      if (!folderName) throw new Error("the profile has no participant code, so its folder cannot be named");
      record ??= await readRecord(folderName);
    }
    const dirRel = `${projectRel}/profiles/${folderName!}`;
    const collectionLabel = code ?? (pseudonymize ? profileSourceId : label);
    let profileSf = await repo.getSource(projectId, profileSourceId);
    let collectionId = record?.collectionId && profileSf.source.collectionIds.includes(record.collectionId) ? record.collectionId : undefined;
    if (!collectionId) {
      collectionId = (await repo.createCollection(projectId, `Profile: ${collectionLabel}`)).id;
      createdCollectionIds.push(collectionId);
      await repo.setMembership(projectId, profileSourceId, { collectionIds: [...profileSf.source.collectionIds, collectionId] });
      profileSf = await repo.getSource(projectId, profileSourceId);
    }
    // Known posts and the listing each was found in (older records: knownPostIds, the main listing).
    const fallbackListing = c.kind === "playlist" ? "playlist" : platform === "instagram" ? "posts" : "videos";
    const knownPosts: Record<string, KnownPost> = {};
    for (const id of record?.knownPostIds ?? []) knownPosts[id] = { listing: fallbackListing };
    for (const [id, k] of Object.entries(record?.knownPosts ?? {})) if (isRecord(k) && typeof k.listing === "string") knownPosts[id] = structuredClone(k);
    const knownBefore = structuredClone(knownPosts);
    const isKnown = (id: string) => Object.hasOwn(knownPosts, id);
    const archive = new Set((await readProjectFile(projectId, `${dirRel}/archive.txt`))?.split("\n").filter(Boolean) ?? []);
    const rec = {
      platform,
      handle: handle ?? linkKey(c),
      profileSourceId,
      collectionId,
      firstCapturedAt: record?.firstCapturedAt ?? at,
      lastCapturedAt: at,
    };
    const recordFiles = () => [
      { rel: `${dirRel}/profile.json`, data: JSON.stringify({ ...rec, knownPostIds: Object.keys(knownPosts), knownPosts } satisfies ProfileRecord, null, 2) },
      { rel: `${dirRel}/archive.txt`, data: [...archive].map((l) => `${l}\n`).join("") },
    ];
    const remember = (e: ListedEntry) => {
      const k = (knownPosts[e.id] ??= { listing: e.listing });
      if (k.listing === NOT_LISTED) k.listing = e.listing; // listed now
      archive.add(archiveLine(platform, e.id));
    };

    const snapName = datedFileName("profile-snapshot", new Date(at), "json", repoTz(repo));
    await save([batchFile("running"), ...recordFiles(), { rel: `${dirRel}/snapshots/${snapName}`, data: JSON.stringify(snapshot, null, 2), dated: true }]);
    await addSnapshotAsset(projectId, profileSourceId, snapshot, platform, tool, at);

    // 4. New posts, one at a time.
    const item: ItemContext = {
      identifiable: anyIdentifiable,
      ...(legalBasis ? { legalBasis } : {}),
      importBatchId: batchId,
      collectionIds: [collectionId],
      includeComments,
      metadataOnly: opts.metadataOnly === true,
      cancelled: isCancelled,
      ...(signal ? { signal } : {}),
    };
    // Whether this listing can be trusted to show what is gone (also used for removed detection below).
    const wholeListings = new Set(results.map((r) => r.listing.listing).filter((l) => !incompleteListings.has(l)));
    const checked = Object.entries(knownBefore).filter(([, k]) => wholeListings.has(k.listing)).map(([id]) => id);
    const overlap = checked.filter((id) => listedIds.has(id)).length;
    // Sanity guard: a list that shares less than half of the known posts is more likely the wrong
    // list (or a login wall) than half the profile deleted.
    // (A playlist's maker may exchange all of it.)
    const plausible = isPlaylist || checked.length === 0 || overlap * 2 >= checked.length;
    /** FR-1072: this post's source, when only a part of the post was saved and this run may complete it. */
    const inPart = async (e: ListedEntry): Promise<string | undefined> => {
      const sid = e.unread || e.gone ? undefined : await core.findExisting(projectId, platform, e.id);
      return sid && (await core.savedInPart(projectId, sid, classifyUrl(e.url), opts, opts.metadataOnly === true)) ? sid : undefined;
    };
    let fresh: ListedEntry[] = [];
    // A post marked as gone that is listed again gets its mark back first (step 5); the next run completes it.
    for (const e of entries) if (!isKnown(e.id) || (!knownPosts[e.id]!.previousAvailability && (await inPart(e)))) fresh.push(e);
    /** `onlyIds` a whole listing no longer has: each is told as failed (removed), after the listed ones (R674 A, R678). */
    let unlisted: ListedEntry[] = [];
    if (opts.onlyIds) {
      // Only these, in the order given, among everything the listing has: but for those without a readable
      // date (`outside`, above) not cut by the run's dates or maximum (the ids were chosen by an earlier
      // listing under the same options; a post whose date the platform changed is still taken, R677). A post already stored is not left out: it
      // takes the duplicate path below and is reported as a duplicate, so a Resume reports every id
      // it was given (R674 A).
      const pool = new Map(listed.map((e) => [e.id, e] as const));
      const left = new Set(outside);
      const ids = [...new Set(opts.onlyIds)].filter((id) => !left.has(id));
      fresh = ids.flatMap((id) => (pool.has(id) ? [pool.get(id)!] : []));
      // Only a whole and plausible listing proves an id gone (R678): the same test as the whole list
      // below, without the run's dates and maximum, which no longer cut a Resume's listing (R677).
      // Otherwise an id not listed is told nothing: it stays to do, and the next Resume takes it.
      const provesGone = plausible && !(listed.length === 0 && checked.length > 0);
      const missing = ids.filter((id) => !listedIds.has(id)).map((id) => ({ id, url: postUrl(platform, id, handle) ?? "", raw: {}, listing: NOT_LISTED }));
      const lists = results.map((r) => r.listing.listing).filter((l) => l !== "highlights");
      /**
       * FR-1035: a run does not keep which of Instagram's lists an id was found in, and one reel can stand in two (the
       * posts list shows reels too), so its neighbours do not tell. Every list asked must prove the id gone, but that of
       * the highlights (`readListings`): it proves nothing, and a highlight, known by its number, is never told. A list
       * that did not come back whole proves nothing either. One without a number (`ends`) does so only when it still
       * shows an older post, whether or not that one is still to do; a pinned one stands first whatever its age, so it does not count.
       */
      const goneFrom = (id: string): boolean =>
        !/^\d{14,}$/.test(id) && lists.length > 0 && lists.every((l) => !incompleteListings.has(l) && (!ends.has(l) || [...(unpinned.get(l) ?? [])].some((x) => madeBefore(x, id))));
      if (provesGone && tool === "gallery-dl") unlisted = missing.filter((e) => goneFrom(e.id));
      // Of the other platforms no list says the platform's own number of posts (R1168, ruling 4). There, and in a playlist, the
      // post is tried by its own address: only the platform's answer about the post itself says that it is gone.
      else if (provesGone && incompleteListings.size === 0) fresh.push(...missing.filter((e) => e.url));
      fresh = fresh.map((e) => undated.get(e.id) ?? e);
    }
    const freshIds = new Set(fresh.map((e) => e.id));
    check();
    const free = opts.onlyIds || opts.maxItems === undefined ? undefined : Math.max(0, opts.maxItems - entries.filter((e) => !e.unread).length);
    await hooks?.onListed?.(fresh, { title: profile.displayName ?? handle ?? label, ...(outside.length ? { outside } : {}), ...(free !== undefined ? { free } : {}) });
    let done = 0;
    let stopped = false;
    /** The last post ended with a lost connection (a second one in a row waits instead, with hooks). */
    let lastLost = false;
    let total = fresh.length + unlisted.length;
    const told = async (e: ListedEntry, out: CaptureOutcome) => {
      report.items.push(out);
      await hooks?.afterItem?.(e, out);
      done++;
      try {
        onProgress?.(done, total, out);
      } catch {
        // a progress callback must not stop the run
      }
    };
    /** FR-1072: a known post whose source the person deleted since: it does not come back, as in any later run. */
    const leaveOut = async (e: ListedEntry, asked: boolean) => {
      total--;
      await hooks?.leftOut?.(e, asked);
    };
    const countEdit = async (sid: string, e: ListedEntry) => {
      const edit = await recordEdit(projectId, sid, e, platform, tool, opts, check, signal).catch((err: unknown) => {
        if (repo.listSourceIds(projectId).includes(sid)) throw err;
        return "deleted" as const; // by the person, while the platform was asked: the run goes on
      });
      if (edit === "edited") report.edited++;
      if (edit === "not-checked") report.editsNotChecked++;
      return edit;
    };
    for (const e of fresh) {
      check();
      if (hooks?.beforeItem) {
        const a = await hooks.beforeItem(e);
        check();
        if (a !== "go") {
          if (a === "pause-disk") Object.assign(report, { status: "paused-disk" as const, reason: plainReason("DISK_NEARLY_FULL") });
          else endAs(a);
          stopped = true;
          break;
        }
      }
      const existing = await core.findExisting(projectId, platform, e.id);
      const knownPost = Object.hasOwn(knownBefore, e.id);
      if (knownPost && !existing) {
        await leaveOut(e, false);
        continue;
      }
      const part = existing ? await inPart(e) : undefined;
      if (part) {
        // The person's edit is looked at first, as for every known post: the new details hold the new words already.
        const edit = await countEdit(part, e);
        if (edit === "policy-changed") {
          policyChanged();
          stopped = true;
          break;
        }
        if (edit === "deleted") {
          await leaveOut(e, true);
          resetWaits();
          continue;
        }
      }
      let out: CaptureOutcome;
      if (existing && !part) {
        // Already in the project (captured on its own before, or stored just before an interruption).
        remember(e);
        out = { url: e.url, status: "duplicate", sourceId: existing };
        report.duplicates++;
        await save(recordFiles(), { key: e.id, outcome: "duplicate", sourceId: existing });
      } else if (e.unread) {
        // Under a date limit, and its own date could not be read: told as its capture would have told it, nothing downloaded.
        out = { url: e.url, status: "failed", errorCode: e.unread, reason: plainReason(e.unread) };
        report.failed++;
        await save([], { key: e.id, outcome: out.status, errorCode: e.unread });
      } else {
        const got = await captureWithBackoff(projectId, platform, e, opts, { ...item, knownPost }, backOff, () => hooked && lastLost);
        if ("ended" in got) {
          // The post in hand is put back: not reported, tried again by the next run.
          if (got.ended === "give-up") gaveUp(got.why);
          else endAs(got.ended);
          stopped = true;
          break;
        }
        out = got;
        if (out.status === "failed" && out.errorCode === "POLICY_CHANGED") {
          policyChanged();
          stopped = true;
          break;
        }
        // With hooks, a failure every later post would share puts this one back and ends the run.
        if (hooked && out.status === "failed" && putBack(out)) {
          stopped = true;
          break;
        }
        if (knownPost && out.status === "failed" && !(await core.findExisting(projectId, platform, e.id))) {
          await leaveOut(e, true); // deleted while it was asked for
          resetWaits();
          continue;
        }
        // Whether this run made the source is what its own record says: an undo deletes what the batch names as created.
        const older =
          out.status === "duplicate" || out.status === "refreshed" ||
          (out.status === "incomplete" && (await repo.getSource(projectId, out.sourceId!).catch(() => undefined))?.source.provenance.importBatchId !== batchId); // deleted at once: not this run's
        if (out.status === "failed") report.failed++;
        else if (out.status === "incomplete") {
          report.incomplete++;
          if (older) stillInPart++;
        } else if (older) report.duplicates++;
        else {
          report.created++;
          if (out.status === "needs-review") needsReview++;
        }
        if (out.sourceId) {
          remember(e);
          if (!older) createdSourceIds.push(out.sourceId);
        }
        await save(out.sourceId ? recordFiles() : [], { key: e.id, outcome: older ? "duplicate" : out.status, ...(out.sourceId ? { sourceId: out.sourceId } : {}), ...(out.errorCode ? { errorCode: out.errorCode } : {}) });
        resetWaits();
      }
      lastLost = out.status === "failed" && out.errorCode === "NETWORK_LOST";
      await told(e, out);
    }
    // A Resume's ids the platform no longer lists: a final failure each, nothing asked of the
    // platform, no beforeItem and no wait (R674 A).
    for (const e of stopped ? [] : unlisted) {
      check();
      const out: CaptureOutcome = { url: e.url, status: "failed", errorCode: "NOT_FOUND_OR_REMOVED", reason: plainReason("NOT_FOUND_OR_REMOVED") };
      report.failed++;
      await save([], { key: e.id, outcome: out.status, errorCode: out.errorCode });
      await told(e, out);
    }

    /** Known posts that are not listed and may lie beyond the end of the list. */
    let beyond = 0;
    // 5–6. Known posts: edits, reappearance; removed detection only for whole lists.
    /** The whole profile was listed; the check for missing posts runs only when the run also completes. */
    const wholeList = !filtered && incompleteListings.size === 0 && plausible && !(entries.length === 0 && checked.length > 0);
    /** FR-1035: a known post may lie beyond the end of its list, so the list cannot be called whole (until each is looked at, any that is missing). */
    let beyondEnd = checked.some((id) => ends.has(knownBefore[id]!.listing) && !listedIds.has(id));
    if (!stopped && (await core.stillAllowed(projectId, platform))) {
      for (const e of entries) {
        check();
        // A place whose video is gone is neither back nor edited.
        if (!isKnown(e.id) || freshIds.has(e.id) || e.gone) continue;
        if (knownPosts[e.id]!.listing === NOT_LISTED) knownPosts[e.id]!.listing = e.listing; // listed now
        const sid = await core.findExisting(projectId, platform, e.id);
        if (!sid) continue;
        const sf = await repo.getSource(projectId, sid);
        if (sf.source.availability.status === "unavailable-on-platform") {
          const k = knownPosts[e.id]!;
          const restore = k.previousAvailability ?? { status: "available" as const };
          delete k.previousAvailability;
          await repo.updateSource(projectId, sid, { availability: restore });
          await save(recordFiles());
          report.reappeared++;
        }
        if ((await countEdit(sid, e)) === "policy-changed") {
          policyChanged();
          break;
        }
      }
      if (!filtered && plausible && report.status === "completed") {
        beyondEnd = false;
        // Where each list ends (newest first): the date of the last post it shows (Instagram: `readListings`).
        const lastOf = new Map<string, number | undefined>(ends);
        for (const [listing, last] of new Map(listed.map((e) => [e.listing, e] as const))) {
          if (tool === "gallery-dl") break;
          const sid = last.timestamp === undefined || last.roughDate ? await core.findExisting(projectId, platform, last.id) : undefined;
          lastOf.set(listing, (sid ? madeAt(await repo.getSource(projectId, sid))?.to : undefined) ?? span(last, Date.now() / 1000)?.to);
        }
        // A video missing from a playlist may only have been taken out of it; one that is gone keeps its place there.
        const gone = new Set(listed.filter((e) => e.gone).map((e) => e.id));
        for (const id of checked) {
          check();
          if (isPlaylist ? !gone.has(id) : listedIds.has(id)) continue;
          const sid = await core.findExisting(projectId, platform, id);
          if (!sid) continue;
          const sf = await repo.getSource(projectId, sid);
          if (sf.source.availability.status === "unavailable-on-platform") continue; // noticed once
          // A list proves a post gone only where the list still went on: an older one may lie beyond its end (R1168, ruling 4).
          const { listing } = knownPosts[id]!;
          if (!isPlaylist && !counted.has(listing) && !((madeAt(sf)?.from ?? -Infinity) > (lastOf.get(listing) ?? Infinity))) {
            if (ends.has(listing)) beyondEnd = true;
            else beyond++;
            continue;
          }
          // The earlier availability (e.g. incomplete) is kept, to be restored if the post returns.
          knownPosts[id] = { ...knownPosts[id]!, previousAvailability: sf.source.availability };
          await save(recordFiles());
          await repo.updateSource(projectId, sid, { availability: { status: "unavailable-on-platform", firstNoticedAt: repoClock(repo)().toISOString() } });
          report.newlyUnavailable++;
        }
      }
    } else if (!stopped) {
      policyChanged();
    }

    // 7. Report, batch record, audit (written after a stop too: they record what happened).
    check();
    // Only a completed run checked the posts missing from the list (R674 C2).
    const whole = wholeList && !beyondEnd && (beyond === 0 || report.newlyUnavailable > 0);
    report.listComplete = whole && report.status === "completed";
    // FR-1035: an error ended an Instagram list part-way (one reel the platform refuses ends it there, at every run): not plainly finished.
    if (tool === "gallery-dl" && report.status === "completed" && results.some((r) => r.partialCode)) Object.assign(report, { errorCode: "LIST_INCOMPLETE", reason: plainReason("LIST_INCOMPLETE") });
    const finishedAt = repoClock(repo)().toISOString();
    rec.lastCapturedAt = finishedAt;
    const reportName = datedFileName("capture", new Date(finishedAt), "md", repoTz(repo));
    // Every end but a failure is a pause of the batch: a later run continues it.
    const state = report.status === "completed" ? "finished" : report.status === "failed" ? "failed" : "paused";
    await save([
      ...recordFiles(),
      batchFile(state, finishedAt),
      { rel: `${dirRel}/reports/${reportName}`, data: reportText(platform, collectionLabel, report, at, finishedAt, whole), dated: true },
    ]);
    return audited(projectId, platform, report);
  }

  /** A profile source of this link already in the project (an earlier run interrupted before its record). */
  async function findProfileSource(projectId: string, c: ClassifiedUrl): Promise<string | undefined> {
    for (const id of repo.listSourceIds(projectId)) {
      try {
        const sf = await repo.getSource(projectId, id);
        const s = sf.source;
        if (s.caseAttributes.genre === "profile" && s.identifiers.platform === c.platform && s.identifiers.url === c.canonicalUrl) return id;
      } catch {
        // unreadable source: not a match
      }
    }
    return undefined;
  }

  /** Records the run in the audit log (counts only: no handle, link or path) and returns the report. */
  async function audited(projectId: string, platform: Platform, r: ProfileCaptureReport): Promise<ProfileCaptureReport> {
    await appendLibraryEvent(repo, projectId, "capture.profile", {
      ...(r.batchId ? { batchId: r.batchId } : {}),
      ...(r.profileSourceId ? { profileSourceId: r.profileSourceId } : {}),
      platform,
      status: r.status,
      listComplete: r.listComplete,
      created: r.created,
      duplicates: r.duplicates,
      incomplete: r.incomplete,
      failed: r.failed,
      newlyUnavailable: r.newlyUnavailable,
      reappeared: r.reappeared,
      edited: r.edited,
      editsNotChecked: r.editsNotChecked,
      ...(r.errorCode ? { errorCode: r.errorCode } : {}),
    });
    return r;
  }

  /**
   * One post through the per-item path (in the platform's lane); a rate-limited attempt — or, when
   * `afterLost()`, a lost connection — waits and retries while waits remain. `ended` when a wait was
   * answered pause or stop, or the waits ran out: the post is then put back (not reported).
   */
  async function captureWithBackoff(
    projectId: string,
    platform: Platform,
    e: ProfileEntry,
    opts: ProfileCaptureOptions,
    item: ItemContext,
    backOff: (why: RunWaitWhy) => Promise<"go" | "pause" | "stop" | "give-up">,
    afterLost: () => boolean,
  ): Promise<CaptureOutcome | { ended: "pause" | "stop" | "give-up"; why: RunWaitWhy }> {
    const perItem: CaptureOptions = {
      transcribe: opts.transcribe,
      ...(opts.transcribeModel ? { transcribeModel: opts.transcribeModel } : {}),
      ...(opts.quality ? { quality: opts.quality } : {}),
      ...(opts.cookiesFromBrowser ? { cookiesFromBrowser: opts.cookiesFromBrowser } : {}),
    };
    for (;;) {
      let out: CaptureOutcome;
      try {
        out = await core.inLane(platform, () => core.captureItem(projectId, e.url, classifyUrl(e.url), perItem, item));
      } catch (err) {
        if (err instanceof PolicyDeniedError) out = { url: e.url, status: "failed", errorCode: "POLICY_DENIED", reason: err.reason };
        else if (err instanceof ProjectLockedError) throw err;
        else out = { url: e.url, status: "failed", errorCode: "CAPTURE_FAILED", reason: plainReason("CAPTURE_FAILED") };
      }
      // Ended while the post downloaded: nothing of it was stored, and nothing more is.
      if (out.status === "failed" && out.errorCode === "CANCELLED") throw new CaptureCancelledError();
      const why: RunWaitWhy | undefined =
        out.status !== "failed" ? undefined : out.errorCode === "RATE_LIMITED" ? "rate-limited" : out.errorCode === "NETWORK_LOST" && afterLost() ? "connection" : undefined;
      if (why) {
        // Ended before or during the wait: no further attempt is started (N7).
        if (item.cancelled?.()) throw new CaptureCancelledError();
        const a = await backOff(why);
        if (item.cancelled?.()) throw new CaptureCancelledError();
        if (a === "go") continue;
        return { ended: a, why };
      }
      return out;
    }
  }

  async function enumerate(
    projectId: string,
    c: ClassifiedUrl,
    opts: ProfileCaptureOptions,
    tool: CaptureTool,
    signal?: AbortSignal,
  ): Promise<{ results: ListingResult[]; error?: string; tool?: string; toolVersion: string }> {
    const results: ListingResult[] = [];
    let toolVersion = "unknown";
    let noSuchTab = false;
    for (const listing of listingsFor(c, opts.contentTypes)) {
      const { work, done } = await core.makeWork();
      try {
        let r;
        try {
          r = await worker.submit(projectId, {
            type: "capture.download",
            input: listing.url,
            output: work,
            ...(signal ? { signal } : {}),
            params: {
              tool,
              // Only the list: yt-dlp gives one flat list, gallery-dl does not wait before each file (FR-1035).
              flatList: true,
              metadataOnly: true,
              // A Resume's `onlyIds` are looked for in the whole listing, so the platform is not
              // asked to cut it by date or number (R677); the run's own limits still apply below.
              // yt-dlp cannot cut a list by date: `limitEntries` does, and only then the maximum counts.
              ...(opts.maxItems && !opts.onlyIds && (tool === "gallery-dl" || !(opts.since || opts.until)) ? { maxItems: opts.maxItems } : {}),
              ...(opts.since && !opts.onlyIds && tool === "gallery-dl" ? { dateAfter: ymd(opts.since) } : {}),
              ...(opts.until && !opts.onlyIds && tool === "gallery-dl" ? { dateBefore: ymd(opts.until) } : {}),
              ...(opts.cookiesFromBrowser ? { cookiesFromBrowser: opts.cookiesFromBrowser } : {}),
            },
          });
        } catch (err) {
          if (err instanceof WorkerJobError && err.code === "NO_SUCH_TAB") {
            noSuchTab = true; // a YouTube channel without this type of video: its other lists stand
            continue;
          }
          if (err instanceof WorkerJobError) return { results, error: err.code, ...(err instanceof WorkerToolError ? { tool: err.tool } : {}), toolVersion };
          if (err instanceof WorkerUnavailableError) return { results, error: "WORKER_UNAVAILABLE", toolVersion };
          throw err;
        }
        const meta = r.meta;
        if (typeof meta.toolVersion === "string" && meta.toolVersion) toolVersion = meta.toolVersion;
        const partialCode = meta.partial === true ? (typeof meta.errorCode === "string" ? meta.errorCode : "EXTRACTOR_ERROR") : undefined;
        const docs: unknown[] = [];
        const infos = (Array.isArray(meta.infoJson) ? meta.infoJson : []).filter((f): f is string => typeof f === "string").sort();
        for (const f of infos) {
          const d = await core.readJson(f, r.encrypted, projectId);
          if (d !== undefined) docs.push(d);
        }
        results.push({ listing, docs, ...(partialCode ? { partialCode } : {}), ...(meta.signInNotUsed === true ? { signInNotUsed: true as const } : {}) });
      } finally {
        await done();
      }
    }
    if (noSuchTab && !results.length) return { results, error: "EXTRACTOR_ERROR", toolVersion };
    return { results, toolVersion };
  }

  async function createProfileSource(
    projectId: string,
    c: ClassifiedUrl,
    profile: ProfileMeta,
    snapshot: Record<string, unknown>,
    o: { tool: CaptureTool; toolVersion: string; batchId: string; identifiable: boolean; legalBasis?: string; cookies: boolean; at: string },
  ): Promise<string> {
    const platform = c.platform;
    const isPlaylist = c.kind === "playlist";
    const account = accountOf(c, profile);
    const handle = account.handle;
    const title = profile.displayName ?? (isPlaylist ? undefined : handle);
    const name = title ?? linkKey(c);
    const evidence: FieldEvidence[] = [];
    const ev = (field: string, value: unknown, ref: string) => evidence.push({ field, value, source: { kind: "platform-json", provider: o.tool, ref }, at: o.at });
    if (title) ev("/title", name, profile.displayName ? "/displayName" : "/handle");
    const creators: SourceDraft["creators"] = account.name || handle ? [profileCreator(c, profile)] : [];
    if (creators.length) ev("/creators", creators, isPlaylist ? (handle ? "/owner/handle" : "/owner/name") : handle ? "/handle" : "/displayName");
    if (profile.url === c.canonicalUrl) ev("/identifiers/url", c.canonicalUrl, "/webpage_url");
    // The snapshot used for verification and kept in provenance, with the identity keys the checks read.
    const vsnap: Record<string, unknown> = {
      ...snapshot,
      ...(profile.displayName ? { title: profile.displayName } : {}),
      ...(account.name ? { channel: account.name } : {}),
      ...(handle ? { uploader_id: handle, owner_username: handle.replace(/^@+/, "") } : {}),
      ...(profile.url ? { webpage_url: profile.url } : {}),
    };
    const draft: SourceDraft = {
      projectIds: [],
      type: "social-post",
      title: { variants: [{ lang: "und", kind: "original", value: name }] },
      creators,
      accessed: o.at,
      identifiers: { platform: platform === "other" ? "other" : platform, url: c.canonicalUrl },
      caseAttributes: { genre: "profile" },
      availability: { status: "available" },
      collectionIds: [],
      tagIds: [],
      participantIds: [],
    };
    const report = verifyDraft(draft, evidence, { platformSnapshot: vsnap });
    const provenance: Provenance = {
      captureMethod: "downloader",
      capturedAt: o.at,
      originalUrl: c.canonicalUrl,
      tool: { name: o.tool, version: o.toolVersion },
      fileHashes: {},
      platformSnapshot: vsnap,
      identification: { method: "platform-json", confidence: applyVerification(1, report) },
      importBatchId: o.batchId,
      legal: { status: "unknown", ...(o.legalBasis ? { basis: o.legalBasis } : {}) },
      identifiable: o.identifiable,
      access: o.cookies ? "signed-in-session" : "public",
    };
    // A profile has no post id or posting date: those required fields are expected to be missing,
    // so only a real disagreement (conflict) sends the profile record to review.
    const conflicts = Object.entries(report.fields).filter(([, v]) => v.status === "conflict");
    const sf = await createSourcePreAuthorized(repo, projectId, draft, [], {
      provenance,
      fieldEvidence: evidence,
      verification: report.fields,
      ...(conflicts.length ? { reviewItem: { fields: Object.fromEntries(conflicts.map(([k, v]) => [k, v.status])), reasons: report.reasons, cause: { kind: "capture-conflict" as const } } } : {}),
    });
    return sf.source.id;
  }

  /** The dated profile snapshot as a derived asset of the profile source. */
  async function addSnapshotAsset(projectId: string, sourceId: string, snapshot: Record<string, unknown>, platform: Platform, tool: CaptureTool, at: string) {
    const { work, done } = await core.makeWork();
    try {
      const key = projectDataKey(repo, projectId);
      const path = await core.writeJson(work, "profile-snapshot.json", snapshot, projectId, !!key);
      await repo.addDerivedAsset(projectId, sourceId, {
        fromPath: path,
        kind: "profile-snapshot",
        tool: "platform",
        ext: "json",
        ...(key ? { fromEncrypted: true } : {}),
        metadata: { capturedAt: at },
        derivation: { parents: [], operation: "profile-snapshot", provider: "platform", ranAt: platform, params: { tool }, at, triggeredBy: "capture" },
      });
    } finally {
      await done();
    }
  }

  /**
   * A known post whose listed caption (YouTube: title only, since listings truncate descriptions)
   * differs from its latest stored snapshot is fetched in full (metadata only). Only when the full
   * metadata differs too is it stored, as a new dated platform-metadata original, plus a title
   * variant when the title changes (rechecked).
   */
  async function recordEdit(
    projectId: string,
    sourceId: string,
    e: ProfileEntry,
    platform: Platform,
    tool: CaptureTool,
    opts: ProfileCaptureOptions,
    check: () => void = () => {},
    signal?: AbortSignal,
  ): Promise<"edited" | "unchanged" | "not-checked" | "policy-changed"> {
    const root = repoLibrary(repo).root;
    const sf = await repo.getSource(projectId, sourceId);
    const metas = sf.assets
      .filter((a) => a.role === "original" && a.kind === "platform-metadata")
      .sort((a, b) => (a.metadata?.capturedAt ?? "").localeCompare(b.metadata?.capturedAt ?? ""));
    const latest = metas.at(-1);
    if (!latest) return "unchanged";
    let stored: unknown;
    try {
      stored = await core.readJson(join(root, ...latest.path.split("/")), latest.encrypted, projectId);
    } catch (err) {
      // R778 M2: a lock is let through (FR-700); any other failure to read the stored snapshot (a damaged sealed file, a
      // permission, an evicted cloud file) leaves this possible edit not checked, and the run goes on.
      if (isLockedRefusal(err)) throw err;
      return "not-checked";
    }
    if (!isRecord(stored)) return "unchanged";
    const differs = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && norm(a) !== norm(b);
    const flat = stripSnapshot(e.raw, { localPrefixes: [root] });
    const suspect = platform === "youtube" ? differs(stored.title, flat.title) : differs(captionOf(stored), captionOf(flat));
    if (!suspect) return "unchanged";
    const now = await core.inLane(platform, () =>
      core.fetchMetadata(
        projectId,
        classifyUrl(e.url),
        {
          transcribe: false,
          ...(opts.cookiesFromBrowser ? { cookiesFromBrowser: opts.cookiesFromBrowser } : {}),
        },
        signal,
      ),
    );
    check(); // ended while it fetched: nothing is stored
    // The post's own data could not be fetched: the edit is counted as not checked, not passed over silently (FR-106).
    if (!now) return "not-checked";
    const newCap = captionOf(now);
    const newYtTitle = platform === "youtube" && typeof now.title === "string" ? now.title : undefined;
    if (!differs(captionOf(stored), newCap) && !(platform === "youtube" && differs(stored.title, newYtTitle))) return "unchanged";
    // Immediately before storing (R42).
    if (!(await core.stillAllowed(projectId, platform))) return "policy-changed";
    check();

    const at = repoClock(repo)().toISOString();
    const { work, done } = await core.makeWork();
    try {
      const key = projectDataKey(repo, projectId);
      // The place of the post by the project's rule, as when it was first captured (FR-1034).
      const { identifiable, legal } = sf.source.provenance;
      const { details, hasLocation } = await core.placeAllowed(projectId, now, { identifiable, legalBasis: legal.basis });
      const path = await core.writeJson(work, "edit.platform-metadata.json", details, projectId, !!key);
      const stamp = eventStamp(at); // in UTC, saying so (FR-807, decision 37 c)
      const file = {
        fromPath: path,
        kind: "platform-metadata",
        ext: "json",
        label: `platform-metadata ${stamp}`,
        ...(key ? { fromEncrypted: true } : {}),
        metadata: { capturedAt: at },
      };
      await (hasLocation ? addLocatedDetails(repo, projectId, sourceId, file) : repo.addOriginalAsset(projectId, sourceId, file));
    } finally {
      await done();
    }

    const newTitle = platform === "youtube" ? newYtTitle : firstLine(newCap);
    if (newTitle) {
      const ref = platform === "youtube" ? "/title" : `/${["description", "desc", "caption"].find((k) => typeof now[k] === "string") ?? "description"}`;
      // Recheck against the first snapshot (provenance) plus the edited text from the new one.
      const ctx = groundingSnapshot(sf.source.provenance.platformSnapshot, platform === "youtube" ? newTitle : (newCap ?? newTitle));
      /** The title with the edited text added, from the source as read inside the governed change. */
      const withEdit = (variants: MultiText["variants"]): MultiText | undefined => {
        if (variants.some((v) => norm(v.value) === norm(newTitle))) return undefined;
        const lang = (variants.find((v) => v.kind === "original") ?? variants[0])?.lang ?? "und";
        return { variants: [...variants, { lang, kind: "original", value: newTitle, producedBy: { by: "machine", tool: "platform-edit", at } }] };
      };
      if (withEdit(sf.source.title.variants)) {
        check();
        // Read, merged and written in one governed, audited transaction (R26): a title edit made
        // meanwhile (by the researcher, or another run) is kept, not overwritten.
        await updateSourceRechecked(repo, projectId, sourceId, (cur) => ({ title: withEdit(cur.title.variants) ?? cur.title }), {
          fieldEvidence: (cur) => {
            const title = withEdit(cur.source.title.variants);
            if (!title) return cur.fieldEvidence;
            const evidence: FieldEvidence = { field: "/title", value: title, source: { kind: "platform-json", provider: tool, ref }, at };
            return [...cur.fieldEvidence, evidence];
          },
          verification: (next) => recheckSourceFile(next, { platformSnapshot: ctx }).verification,
        });
      }
    }
    return "edited";
  }

  /** A captureUrl outcome for a profile link (the profile source stands for the run). */
  function outcomeOf(url: string, r: ProfileCaptureReport): CaptureOutcome {
    if (r.status === "failed" || !r.profileSourceId) {
      return { url, status: "failed", errorCode: r.errorCode ?? "CAPTURE_FAILED", reason: r.reason ?? plainReason(r.errorCode ?? "CAPTURE_FAILED"), ...(r.heldSecret ? { heldSecret: true } : {}) };
    }
    const summary = `${r.created} new post(s) saved, ${r.failed + r.incomplete} not saved completely.`;
    if (r.status === "paused-rate-limited") return { url, status: "incomplete", sourceId: r.profileSourceId, errorCode: "RATE_LIMITED", reason: `${r.reason} ${summary}` };
    // A run that a download run's hooks paused or stopped (never one started by a link alone).
    if (r.status !== "completed") return { url, status: "incomplete", sourceId: r.profileSourceId, ...(r.errorCode ? { errorCode: r.errorCode } : {}), ...(r.tool ? { tool: r.tool } : {}), reason: `${r.reason ?? plainReason("RUN_PAUSED")} ${summary}` };
    return { url, status: "created", sourceId: r.profileSourceId, reason: summary };
  }

  return { captureProfile, listProfile, outcomeOf };
}

/** The provenance snapshot plus an edited text under a free text key, for grounding both versions. */
function groundingSnapshot(prov: unknown, edited: string | undefined): Record<string, unknown> {
  const base: Record<string, unknown> = isRecord(prov) ? { ...prov } : {};
  if (!edited) return base;
  const key = ["caption", "text", "fulltitle", "title", "description"].find((k) => typeof base[k] !== "string") ?? "text";
  base[key] = edited;
  return base;
}

const PLATFORM_NAMES: Record<Platform, string> = { youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok", other: "Other" };

/** The plain-language capture report (no links, no paths). */
function reportText(platform: Platform, label: string, r: ProfileCaptureReport, startedAt: string, finishedAt: string, wholeList: boolean): string {
  const gaveUp = plainReason("RATE_LIMITED_GAVE_UP");
  const lostGaveUp = plainReason("NETWORK_LOST_GAVE_UP");
  const status =
    r.status === "completed"
      ? (r.reason ?? "Finished.")
      : r.status === "paused-rate-limited"
        ? r.reason === gaveUp
          ? gaveUp
          : "Paused because the platform is limiting requests. Run the capture again later; it continues where it stopped."
        : r.status === "paused"
          ? plainReason("RUN_PAUSED")
          : r.status === "stopped"
            ? plainReason("RUN_STOPPED")
            : r.status === "paused-disk"
              ? (r.reason ?? plainReason("DISK_NEARLY_FULL"))
              : r.status === "paused-tool"
                ? (r.reason ?? toolMissingReason(r.tool))
                : r.reason === lostGaveUp
                  ? lostGaveUp
                  : `Stopped. ${r.reason ?? ""}`.trim();
  const lines = [
    `# Profile capture report`,
    "",
    `- Platform: ${PLATFORM_NAMES[platform]}`,
    `- Profile: ${label}`,
    `- Started: ${startedAt}`,
    `- Finished: ${finishedAt}`,
    `- Result: ${status}`,
    "",
    "## Counts",
    "",
    `- New posts saved: ${r.created}`,
    `- Already in the project: ${r.duplicates}`,
    `- Saved only in part: ${r.incomplete}`,
    `- Could not be saved: ${r.failed}`,
    `- No longer available on the platform (newly noticed): ${r.newlyUnavailable}`,
    `- Available again: ${r.reappeared}`,
    `- Captions edited since the last capture: ${r.edited}`,
    ...(r.editsNotChecked ? [`- ${editsNotCheckedText(r.editsNotChecked)}`] : []),
    "",
    r.listComplete
      ? "The whole profile was listed, so posts missing from it were checked."
      : wholeList
        ? "The whole profile was listed, but the capture did not finish, so posts missing from it were not checked."
        : // FR-1035: a list that was not whole can still have shown that a post is gone.
          r.newlyUnavailable
          ? plainReason("LIST_INCOMPLETE")
          : "The profile was not listed completely (cut short, or limited by date, type or number), so no post was marked as no longer available.",
  ];
  const problems = r.items.filter((o) => o.status === "failed" || o.status === "incomplete");
  if (problems.length) {
    lines.push("", "## Posts not saved completely", "");
    for (const o of problems) {
      const id = classifyUrl(o.url).postId ?? "unknown post";
      lines.push(`- Post ${id}: ${o.reason ?? plainReason(o.errorCode ?? "CAPTURE_FAILED")}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
