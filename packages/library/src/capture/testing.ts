/**
 * Test-only helpers for link capture (not exported from the package): an in-process stand-in for
 * the media worker's HTTP API that runs `capture.download` with whatever `yt-dlp` / `gallery-dl` is
 * first on PATH (the fake tools in tests/fixtures/fake-tools), mirroring the Python worker's
 * arguments, refusals, output listing (comments split out, partial results) and error mapping (as of
 * FR-1029 and FR-840; see "The worker's own rules" below and testing.test.ts), and answers `audio.transcribe` with a canned
 * transcript (one of two segments flagged).
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FAKE_TOOLS_DIR = fileURLToPath(new URL("../../tests/fixtures/fake-tools/", import.meta.url));
export const CAPTURE_FIXTURES_DIR = fileURLToPath(new URL("../../tests/fixtures/capture/", import.meta.url));
export const STUB_TOKEN = "stub-token-0123456789";

export interface SubmittedJob {
  type: string;
  input: string;
  output: string;
  params: Record<string, unknown>;
}

export interface ToolWorker {
  baseUrl: string;
  token: string;
  submitted: SubmittedJob[];
  /** Most capture jobs that ran at the same time. */
  maxConcurrent: number;
  close(): Promise<void>;
}

// ---- The worker's own rules (services/media-worker/ao_worker/download.py as of FR-1029 and FR-840, R674 B and R678):
// how the downloaders' lines are read (the error patterns in the same order with the same guards),
// the arguments per quality, the ffmpeg refusal, when a failed download is kept as partial, and the
// platform's reason. Not copied: the worker's redaction of the reason, all of the redaction of the error detail but the
// queries of its addresses, its look at the disk's free space, the progress lines, the JavaScript runtime argument, and
// its recursive output listing.

// First match wins; the order matters ("Private video. Sign in if ..." is PRIVATE, not LOGIN_REQUIRED).
// Its cases, shared with the worker's tests: services/media-worker/tests/fixtures/download-error-cases.json (FR-773).
export const ERROR_PATTERNS: Array<[string, RegExp]> = [
  // A YouTube channel without the type of video that was asked for (the library lists its other types).
  ["NO_SUCH_TAB", /This channel does not have a \w+ tab/i],
  ["TOOL_NOT_INSTALLED", /ffmpeg not found|ffmpeg is not installed/i],
  ["PRIVATE", /private video|this (account|profile|user) is private|is private\b|private (account|profile|post)/i],
  ["GEO_BLOCKED", /not (made this video )?available in your (country|region|location)|geo[- ]?(restrict|block)|region locked|blocked it in your country/i],
  // 5xx: the server asks to be tried later (before NOT_FOUND_OR_REMOVED: "Service Unavailable").
  ["RATE_LIMITED", /\b429\b|too many requests|rate[- ]?limit|HTTP ?Error:? '?5\d\d|content isn'?t available, try again later|captcha challenge/i],
  ["LOGIN_REQUIRED", /sign in to confirm|log ?in required|login required|requires? (a )?log ?in|--cookies|authentication|age[- ]?restricted|you need to log in|log in to|HTTP redirect to (login|challenge) page/i],
  ["DISK_FULL", /No space left on device|ENOSPC|disk (is )?full/i],
  [
    "NETWORK_LOST",
    /urlopen error|timed out|Failed to resolve '|Failed to establish a new connection|Connection (reset|refused|aborted|broken)|EOF occurred in violation of protocol|\d+ bytes read, \d+ more expected|Got error: \d+ bytes read|Downloaded \d+ bytes, expected \d+ bytes|Network is unreachable|No route to host|Temporary failure in name resolution|Name or service not known|nodename nor servname|getaddrinfo failed|Remote end closed connection|IncompleteRead|Did not get any data blocks|fragment \d+ not found|Network is down|curl: \((?:6|7|16|18|28|35|52|55|56|92)\)/i,
  ],
  ["NOT_FOUND_OR_REMOVED", /video unavailable|requested post not available|has been removed|\b404\b|not found|does not exist|no longer available|has been deleted|account (has been )?(terminated|suspended)|unavailable/i],
];

/**
 * The downloader's text in lines where the worker's `str.splitlines()` splits it for what a downloader
 * writes: at \n, \r\n and a lone \r (yt-dlp rewrites its progress line with \r) (R705).
 * Python also splits at \v, \f, \x1c-\x1e, \x85, \u2028 and \u2029; these are not expected in a downloader's text.
 */
function downloaderLines(stderr: string): string[] {
  return stderr.split(/\r\n|\r|\n/);
}

/** The worker's rules for reading the lines, by their names there (`_SPLIT_ERROR_RE` and so on; why, is said there). */
const SPLIT_ERROR_RE = /(ERROR:)\s+(?=\[download\])/g;
const HTTP_ANSWER_RE = /HTTP ?Error:? '?\d{3}/i;
const PIECE_RE = /fragment \d+ not found/i;
const GDL_ERROR_RE = /^\[[^\]\s]+\]\[error\] /i;
const NAMELESS_RE = /^\[[^\]\s]+\]\[error\] (?:An unexpected error occurred: UnboundLocalError|NotFoundError: Requested \w+ could not be found|Failed to download )|^ERROR: \[tiktok:user\] [^:]+: Unable to extract secondary user ID/;
const SLOWED_RE = /^\[[^\]\s]+\]\[(?:info|warning)\] .*429 Too Many Requests/;
const CAUSE_RE = /^(?:\[downloader\.\w+\]\[warning\]|gallery_dl\.exception\.HttpError:|WARNING: \[tiktok:user\] [^:]+: Unable to download user webpage:) (.*?)(?: for '.*)?$/;
const FALLBACK_RE = /^\[download\]\[info\] Trying fallback URL #(\d+)/;

const GONE_WORDS_RE = /^\[[^\]\s]+\]\[error\] .*Requested post not available$/;
const IG_401_RE = /^(?:\[instagram\]\[error\] |gallery_dl\.exception\.)HttpError: '401 Unauthorized'/;
const IG_400_RE = /^\[instagram\]\[error\] HttpError: '400 Bad Request' for 'https:\/\/www\.instagram\.com\/api\/v1\/media\/\d+\/info\/'/;
const NOT_THE_TOOLS_RE = /https?:\/\/[^\s'"]+|(?<=\] )(?<!\]\[error\] )[^\s:]+(?=: )|(?<=: )['"](?:\/|\\\\|[A-Za-z]:\\).*|(?<=members on level: ).*/g;

const NO_COOKIES_RE = /^(?:\[cookies\]\[info\] )?Extracted 0 cookies from /m;
const NOT_SIGNED_IN_RE = /^WARNING: (?:find-generic-password failed|cannot decrypt v10 cookies|.*account cookies are no longer valid)|^\[[^\]\s]+\]\[warning\] cookies: /m;
const MISSING_MEDIA_RE = /^\[instagram\]\[warning\] Missing media in post /m;

/** The worker's `map_error`: the error lines (yt-dlp `ERROR:`, gallery-dl `[x][error]`), else the whole text; for lines that name no cause, what stands before them. */
export function mapError(stderr: string, signedIn = false): string {
  const every = downloaderLines(stderr.replace(SPLIT_ERROR_RE, "$1 "));
  const own = every.filter((l) => GDL_ERROR_RE.test(l));
  const lines = own.length ? own : every.filter((l) => l.includes("ERROR"));
  const named = lines.filter((l) => !NAMELESS_RE.test(l));
  const code = named.length || !lines.length ? codeOf(named.length ? named.join("\n").replace(NOT_THE_TOOLS_RE, "") : stderr) : "EXTRACTOR_ERROR";
  if (code === "NOT_FOUND_OR_REMOVED" && named.some((l) => GONE_WORDS_RE.test(l)) && every.some((l) => SLOWED_RE.test(l))) return "RATE_LIMITED";
  if (code === "EXTRACTOR_ERROR" && named.some((l) => IG_400_RE.test(l))) return "NOT_FOUND_OR_REMOVED";
  if (code === "EXTRACTOR_ERROR" && every.some((l) => IG_401_RE.test(l))) return signedIn ? "RATE_LIMITED" : "LOGIN_REQUIRED";
  if (code !== "EXTRACTOR_ERROR" || named.length === lines.length) return code;
  const causes = new Set<string | undefined>();
  let cause: string | undefined;
  let before: Array<string | undefined> = [];
  let slowed = false;
  for (const l of every) {
    const slow = SLOWED_RE.test(l);
    slowed ||= slow;
    const m = CAUSE_RE.exec(l);
    const next = FALLBACK_RE.exec(l);
    if (slow) cause = "RATE_LIMITED";
    else if (m) cause = codeOf(`HttpError: ${m[1]}`);
    else if (next) before = next[1] === "1" ? [cause] : [...before, cause];
    else if (NAMELESS_RE.test(l)) {
      const picture = l.includes("[error] Failed to download ");
      for (const c of picture || !slowed ? [cause, ...before] : ["RATE_LIMITED"]) causes.add(c);
    }
  }
  return ["RATE_LIMITED", "NETWORK_LOST"].find((c) => causes.has(c)) ?? code;
}

/** The worker's `_code_of`. */
function codeOf(text: string): string {
  // An HTTP answer means the connection worked: such a text is never a lost connection.
  const httpAnswer = HTTP_ANSWER_RE.test(text);
  for (const [code, re] of ERROR_PATTERNS) {
    if (code === "NETWORK_LOST" && httpAnswer) continue;
    // A piece of the file that did not come says nothing about the post: it is there.
    if (code === "NOT_FOUND_OR_REMOVED" && PIECE_RE.test(text)) continue;
    if (re.test(text)) return code;
  }
  return "EXTRACTOR_ERROR";
}

const H264_AAC = "vcodec:h264,acodec:m4a";
const QUALITY_FORMATS: Record<string, string> = { best: "bv*+ba/b", "1080p": "bv*+ba/b", "720p": "bv*+ba/b", audio: "ba[ext=m4a]/ba/b", ready: "b" };
/** TikTok's only sound apart is the music record: a finished file goes first (FR-1027). */
const TIKTOK_FORMATS: Record<string, string> = { best: "b/bv*+ba", "1080p": "b/bv*+ba", "720p": "b/bv*+ba", audio: "b/ba", ready: "b" };
const QUALITY_SORT: Record<string, string> = { best: `res,fps,${H264_AAC}`, "1080p": `res:1080,fps,${H264_AAC}`, "720p": `res:720,fps,${H264_AAC}` };
const QUALITY_EXTRA_ARGS: Record<string, string[]> = { audio: ["-x", "--audio-format", "m4a"] };
/** Only "ready" can be saved without ffmpeg; the others refuse to run. */
const QUALITY_WITHOUT_FFMPEG = new Set(["ready"]);
/** Asked for nothing and ffmpeg is there: the app's default quality; without ffmpeg "ready". */
const DEFAULT_QUALITY = "720p";

/** The worker's name for the site's own comment count while yt-dlp fetches the comments (its REPORTED_COUNT, FR-840). */
const REPORTED_COUNT = "ao_reported_comment_count";

/** The worker's `_on_tiktok`. */
const onTikTok = (url: string) => /^(.+\.)?tiktok\.com$/.test(new URL(url).hostname);
const onInstagram = (url: string) => /^(.+\.)?instagram\.com$/.test(new URL(url).hostname);

/**
 * The worker's `build_ytdlp_args` (`ffmpeg`: whether ffmpeg was found; the stand-in names no path). As there, `out` is in
 * no argument: the tool is started in that folder and told none (FR-1184).
 */
export function ytdlpArgs(url: string, out: string, p: Record<string, unknown>, ffmpeg: boolean): string[] {
  const args = [
    "--ignore-config", "--newline", "--no-color",
    "-o", "%(id)s.%(ext)s",
    "--write-info-json", "--write-thumbnail", "--no-overwrites",
    "--sleep-requests", "2", "--sleep-interval", "3", "--max-sleep-interval", "8",
    "--retries", "3",
  ];
  if (p.archiveFile) args.push("--download-archive", String(p.archiveFile));
  if (p.flatList) args.push("--flat-playlist", "--no-clean-info-json", "--extractor-args", "youtubetab:approximate_date");
  else args.push("--no-playlist");
  if (onTikTok(url) && !p.flatList) args.push("--playlist-items", "0");
  if (p.maxItems) args.push("--playlist-end", String(Math.trunc(Number(p.maxItems))));
  if (p.dateAfter) args.push("--dateafter", String(p.dateAfter));
  if (p.dateBefore) args.push("--datebefore", String(p.dateBefore));
  if (p.metadataOnly) args.push("--skip-download");
  if (p.includeComments) args.push("--write-comments", "--parse-metadata", `%(comment_count)s:^(?P<${REPORTED_COUNT}>\\d+)$`);
  if (p.cookiesFromBrowser) args.push("--cookies-from-browser", String(p.cookiesFromBrowser));
  const enumeration = !!(p.flatList || p.metadataOnly);
  const quality = (typeof p.quality === "string" && p.quality) || (ffmpeg ? DEFAULT_QUALITY : "ready");
  if (!enumeration && QUALITY_FORMATS[quality]) {
    args.push("-f", (onTikTok(url) ? TIKTOK_FORMATS : QUALITY_FORMATS)[quality]!);
    if (QUALITY_SORT[quality]) args.push("-S", QUALITY_SORT[quality]!);
    args.push(...(QUALITY_EXTRA_ARGS[quality] ?? []));
    // Joined picture and sound are always mp4.
    if (QUALITY_SORT[quality]) args.push("--merge-output-format", "mp4");
  }
  if (!enumeration) {
    // The captions are only listed here; a run of its own fetches them once the video is there (FR-1025).
    args.push("--write-subs", "--sub-langs", "-all", ...(onInstagram(url) ? [] : ["--abort-on-error"]), "--match-filters", "!is_live");
    // A video whose pieces could not all be fetched fails; it is never stored cut short.
    args.push("--abort-on-unavailable-fragments");
  }
  if (ffmpeg) args.push("--ffmpeg-location", "ffmpeg");
  return [...args, "--", url];
}

/** The worker's `original_caption`: the automatic caption in the language that is spoken, or undefined. */
function originalCaption(info: Record<string, unknown>): string | undefined {
  const own = String(info.language ?? "").split("-")[0];
  const rank = (n: string) => (n.split("-")[0] === own ? 0 : 2) + (n.endsWith("-orig") ? 0 : 1);
  return Object.entries((info.automatic_captions ?? {}) as Record<string, Array<{ url?: string }>>)
    .filter(([n, forms]) => /^(?!all$)[A-Za-z0-9][\w-]*$/.test(n) && !String(forms[0]?.url).includes("tlang="))
    .map(([n]) => n)
    .sort((a, b) => rank(a) - rank(b))[0];
}

/** The worker's `captions_to_fetch`: the author's captions in every language, then the automatic one that is spoken. */
function captionsToFetch(info: Record<string, unknown>): string[] {
  const names = Object.keys((info.subtitles ?? {}) as object).filter((n) => n !== "live_chat" && /^(?!all$)[A-Za-z0-9][\w-]*$/.test(n));
  const spoken = originalCaption(info);
  return spoken === undefined || names.includes(spoken) ? names : [...names, spoken];
}

/** gallery-dl's `datetime(Y, M, D)`, `plusDays` later. */
function gdlDate(d: string, plusDays = 0): string {
  const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8) + plusDays));
  return `datetime(${t.getUTCFullYear()}, ${t.getUTCMonth() + 1}, ${t.getUTCDate()})`;
}

/** The worker's `build_gallerydl_args`. */
export function gallerydlArgs(url: string, out: string, p: Record<string, unknown>): string[] {
  const args = ["--config-ignore", "--write-metadata", "-D", "."];
  // Before every file, also one that is not downloaded: a list downloads none (FR-1035).
  if (!p.flatList) args.push("--sleep", "3-8");
  // Nothing the tool learned about a person is kept for a later run, and it has no file of its own (FR-1033).
  args.push("-o", "user-cache=memory", "-o", "cache.file=:memory:");
  if (p.archiveFile) args.push("--download-archive", String(p.archiveFile));
  // Of whole posts, not of their pictures, the number after the dates; read no further than the first post that is too old
  // and not pinned (FR-1035). A highlight's date is the time it was last watched: neither is asked of the tool then.
  const filters: string[] = [];
  if (p.dateAfter) filters.push(`(date >= ${gdlDate(String(p.dateAfter))} or (not pinned and abort()))`);
  if (p.dateBefore) filters.push(`date < ${gdlDate(String(p.dateBefore), 1)}`); // inclusive, like yt-dlp --datebefore
  if (!(filters.length && /instagram\.com\/[^/]+\/highlights\/?$/.test(url))) {
    if (filters.length) args.push("--post-filter", filters.join(" and "));
    if (p.maxItems) args.push("--post-range", `1-${Math.trunc(Number(p.maxItems))}`);
  }
  if (p.metadataOnly) args.push("--no-download", "--verbose");
  if (p.cookiesFromBrowser) {
    const site = /(?:^|\.)(instagram\.com|tiktok\.com)$/i.exec(new URL(url).hostname)?.[1];
    args.push("--cookies-from-browser", site ? `${String(p.cookiesFromBrowser)}/.${site}` : String(p.cookiesFromBrowser));
  }
  return [...args, "--", url];
}

/** After these a download never counts as partial, whatever was written. */
const DOWNLOAD_FAILS_ALWAYS = new Set(["NETWORK_LOST", "DISK_FULL", "TOOL_NOT_INSTALLED"]);
/** The same for the picture tool's posts: the whole post is asked for again. */
const PICTURES_FAIL_ALWAYS = new Set(["RATE_LIMITED", "NETWORK_LOST", "DISK_FULL"]);
const MEDIA_SUFFIXES = new Set([".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".flv", ".3gp", ".ts", ".mpg", ".mpeg", ".mp3", ".m4a", ".aac", ".opus", ".ogg", ".oga", ".wav", ".flac", ".weba"]);
/** abc.f137.mp4, abc.fhls-720p.mp4: one stream, not yet joined. */
const UNJOINED_RE = /\.f[^.]+\.[^.]+$/;
const NOT_JOINED = "merging of multiple formats but ffmpeg is not installed";
const SKIP_SUFFIXES = [".part", ".ytdl", ".temp", ".tmp"];

function isFinishedMedia(path: string): boolean {
  const name = basename(path);
  // A join or download still in progress.
  if (name.includes(".temp.") || name.includes(".part") || name.endsWith(".ytdl")) return false;
  const dot = name.lastIndexOf(".");
  return dot > 0 && MEDIA_SUFFIXES.has(name.slice(dot).toLowerCase()) && !UNJOINED_RE.test(name);
}

/**
 * Whether a job that ended with an error keeps what it wrote (partial) or fails (the worker's rule):
 * a yt-dlp download is kept only when a finished video or audio file was written and the failure is
 * not a lost connection, a full disk or a missing ffmpeg; a picture post is kept unless it was slowed down
 * or lost its connection, or the disk is full; an enumeration keeps the details files it wrote, a yt-dlp
 * list only when at least one post (`posts`) came, and neither on a full disk.
 */
export function downloadKept(tool: string, p: Record<string, unknown>, code: string, files: string[], infos: string[], posts?: number): boolean {
  const enumeration = !!(p.flatList || p.metadataOnly);
  if (tool === "yt-dlp" && !enumeration) return !DOWNLOAD_FAILS_ALWAYS.has(code) && files.some(isFinishedMedia);
  if (enumeration) return code !== "DISK_FULL" && (tool === "yt-dlp" && p.flatList ? !!posts : infos.length > 0);
  return !PICTURES_FAIL_ALWAYS.has(code) && files.length > 0;
}

/** The worker's `_name_thumbnails`: TikTok's `<id>.image` gets the ending of what it is. */
async function nameThumbnails(out: string): Promise<void> {
  const starts: Array<[RegExp, string]> = [
    [/^\xff\xd8\xff/, "jpg"], [/^RIFF.{4}WEBP/s, "webp"], [/^\x89PNG/, "png"], [/^GIF8/, "gif"], [/^.{4}ftypavi[fs]/s, "avif"], [/^.{4}ftyp(hei[cx]|mif1)/s, "heic"],
  ];
  for (const n of (await readdir(out)).filter((x) => x.endsWith(".image"))) {
    const head = (await readFile(join(out, n))).toString("latin1");
    const ending = starts.find(([re]) => re.test(head))?.[1];
    if (ending) await rename(join(out, n), join(out, n.replace(/image$/, ending)));
  }
}

const PLATFORM_REASON_RE = /ERROR: \[[^\]]+\] [^:]+: (.+)/;
const REASON_CUTS = ["; please report", " (caused by", " See "];
const OPTION_CUT_RE = /\s+(?:use\s+)?--[A-Za-z]/i;
const URL_RE = /\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s'"<>]+/g;
const REASON_REFUSED = ["Errno", "urlopen", "ConnectionPool", "HTTP Error", "Traceback", "/Users/", "/home/", "/var/", "/tmp/", "~/"];
/** Only for these failures is the platform's sentence about the video. */
const PLATFORM_REASON_CODES = new Set(["PRIVATE", "GEO_BLOCKED", "NOT_FOUND_OR_REMOVED", "LOGIN_REQUIRED"]);
const ABOUT_THE_VIDEO_RE = /^(Join this channel to get access|This video is available to this channel.s members|Premieres? (in|will begin)|This live event will begin|This video requires payment|This video is DRM protected)/;
const PLATFORM_REASON_MAX = 200;

/** The worker's `_whole_sentences`. */
function wholeSentences(text: string): string {
  const end = [...text.matchAll(/[.!?](?=\s|$)/g)].at(-1);
  return end ? text.slice(0, end.index + 1) : "";
}

/**
 * The worker's `shown_reason`, by its visible rule: only for the four codes about the video (and the known refusals
 * that have no code of their own), the
 * words after the last `ERROR: [x] id: `, cut where the downloader speaks for itself, links removed,
 * at most 200 characters, whole sentences (one that alone is too long ends in `…` at a word). (The worker's redaction is not copied.)
 */
export function platformReason(stderr: string, code: string): string | undefined {
  if (!PLATFORM_REASON_CODES.has(code) && code !== "EXTRACTOR_ERROR") return undefined;
  let reason: string | undefined;
  for (const line of downloaderLines(stderr)) {
    const m = PLATFORM_REASON_RE.exec(line);
    if (m) reason = m[1];
  }
  if (reason === undefined) return undefined;
  const cuts = REASON_CUTS.map((c) => reason!.indexOf(c)).filter((i) => i >= 0);
  const option = OPTION_CUT_RE.exec(reason);
  if (option) cuts.push(option.index);
  if (cuts.length) reason = reason.slice(0, Math.min(...cuts));
  if (option && option.index === Math.min(...cuts)) reason = wholeSentences(reason) || reason;
  reason = reason.replace(URL_RE, "").replace(/ {2,}/g, " ").trim();
  if (!reason || REASON_REFUSED.some((bad) => reason!.includes(bad))) return undefined;
  if (reason.length > PLATFORM_REASON_MAX) {
    const head = reason.slice(0, PLATFORM_REASON_MAX - 1);
    const space = head.lastIndexOf(" ");
    reason = wholeSentences(head) || `${(space > 0 ? head.slice(0, space) : head).trimEnd()}…`;
  }
  return code !== "EXTRACTOR_ERROR" || ABOUT_THE_VIDEO_RE.test(reason) ? reason : undefined;
}

/** The arguments of the worker's `_fetch_captions`: the run for the captions, by the first run's details file `info`. */
export function captionArgs(url: string, names: string[], info: string, p: Record<string, unknown>): string[] {
  return [
    "--ignore-config", "--newline", "--no-color", "-o", "%(id)s.%(ext)s",
    "--ignore-errors", "--no-overwrites", "--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", names.join(","),
    ...(onTikTok(url) ? [] : ["--sleep-subtitles", "2"]), "--retries", "3",
    ...(p.cookiesFromBrowser ? ["--cookies-from-browser", String(p.cookiesFromBrowser)] : []), "--load-info-json", info,
  ];
}

/** `cwd`: the folder a download's tool is started in, as the worker starts it (FR-1184). */
function run(cmd: string, args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: process.env, stdio: ["ignore", "pipe", "pipe"], ...(cwd ? { cwd } : {}) });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    p.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

/** What the worker takes out of a list's info JSON (its `_PRIVATE_KEYS`, FR-1006): what yt-dlp cleans, but for the posts. */
const PRIVATE_KEYS = new Set([
  "requested_downloads", "requested_formats", "requested_subtitles", "requested_entries", "filepath", "_filename",
  "filename", "infojson_filename", "original_url", "playlist_autonumber", "_format_sort_fields", "http_headers", "cookies",
]);
const cleaned = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(cleaned)
    : v !== null && typeof v === "object"
      ? Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== null && !k.startsWith("__") && !PRIVATE_KEYS.has(k)).map(([k, x]) => [k, cleaned(x)]))
      : v;
/** A list that ended early although the tool reports success (the worker's `_SHORT_LIST_RE`). */
const SHORT_LIST_RE = /Incomplete data received(?!\. Retrying)|Unsupported lockup view model content type/;

/** YouTube's 429 for a post, told only in a warning (the worker's `_LIMITED_WARNING_RE`). */
const LIMITED_WARNING_RE = /^WARNING:(?!.*(?:subtitles|thumbnail)).*HTTP Error 429/m;

/** The worker's `_clean_lists`: cleans each list, keeps its posts and counts them; undefined when no file holds a list. */
async function cleanLists(out: string): Promise<number | undefined> {
  let posts: number | undefined;
  for (const n of (await readdir(out)).filter((x) => x.endsWith(".info.json"))) {
    const info = JSON.parse(await readFile(join(out, n), "utf8")) as Record<string, unknown>;
    if (Array.isArray(info.entries)) posts = (posts ?? 0) + info.entries.filter((e) => e !== null && typeof e === "object").length;
    await writeFile(join(out, n), JSON.stringify(cleaned(info)));
  }
  return posts;
}

/** The same without any list named `comments`, at every level (a number of that name is a count and stays). */
const withoutComments = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(withoutComments)
  : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === "comments" && Array.isArray(x))).map(([k, x]) => [k, withoutComments(x)]))
  : v;
/** As the worker does (FR-1007): people's comments leave every info JSON, and go to <id>.comments.json only when asked for; the count set aside becomes Instagram's `comment_count` again (FR-840). */
async function takeOutComments(out: string, wanted: boolean): Promise<void> {
  for (const n of (await readdir(out)).filter((x) => x.endsWith(".info.json"))) {
    const info = JSON.parse(await readFile(join(out, n), "utf8")) as Record<string, unknown>;
    if (wanted && Array.isArray(info.comments)) await writeFile(join(out, n.replace(/\.info\.json$/, ".comments.json")), JSON.stringify(info.comments));
    const { [REPORTED_COUNT]: reported, ...rest } = withoutComments(info) as Record<string, unknown>;
    if (reported !== undefined && rest.extractor_key === "Instagram") rest.comment_count = Number(reported);
    await writeFile(join(out, n), JSON.stringify(rest));
  }
}

async function runCapture(body: SubmittedJob, ffmpeg: boolean): Promise<Record<string, unknown>> {
  const p = body.params;
  const tool = (p.tool as string | undefined) ?? "yt-dlp";
  const out = body.output;
  await mkdir(out, { recursive: true });
  const enumeration = !!(p.flatList || p.metadataOnly);
  if (tool === "yt-dlp" && !ffmpeg && !enumeration && typeof p.quality === "string" && !QUALITY_WITHOUT_FFMPEG.has(p.quality)) {
    // As the worker: a better quality without ffmpeg refuses to run rather than save less.
    return { status: "failed", error: { code: "TOOL_NOT_INSTALLED", message: "ffmpeg is not installed", tool: "ffmpeg" } };
  }
  const args = tool === "yt-dlp" ? ytdlpArgs(body.input, out, p, ffmpeg) : gallerydlArgs(body.input, out, p);
  const version = (await run(tool, ["--version"])).stdout.trim().split("\n")[0] ?? null;
  const r = await run(tool, args, out);
  // An ffmpeg that is there but cannot start: picture and sound stay two files, and yt-dlp may end with 0.
  const unjoined = (f: string) => MEDIA_SUFFIXES.has(f.slice(f.lastIndexOf(".")).toLowerCase()) && UNJOINED_RE.test(f);
  if (tool === "yt-dlp" && !enumeration && (r.stderr.includes(NOT_JOINED) || (r.code === 0 && (await readdir(out)).some(unjoined)))) {
    return { status: "failed", error: { code: "TOOL_NOT_INSTALLED", message: "ffmpeg is not installed", tool: "ffmpeg" } };
  }
  if (tool === "yt-dlp" && !enumeration && r.code === 0 && (await readdir(out)).some(isFinishedMedia)) {
    // As the worker's `_fetch_captions` (its time limit and its log line are not copied).
    for (const n of (await readdir(out)).filter((x) => x.endsWith(".info.json"))) {
      const names = captionsToFetch(JSON.parse(await readFile(join(out, n), "utf8")) as Record<string, unknown>);
      if (!names.length) continue;
      await run(tool, captionArgs(body.input, names, join(out, n), p), out);
    }
  }
  const isList = tool === "yt-dlp" && !!p.flatList;
  const posts = isList ? await cleanLists(out) : undefined;
  if (tool === "yt-dlp") await takeOutComments(out, !!p.includeComments);
  if (tool === "yt-dlp") await nameThumbnails(out);
  const files: string[] = [];
  const infos: string[] = [];
  const comments: string[] = [];
  for (const n of (await readdir(out)).sort()) {
    if (SKIP_SUFFIXES.some((x) => n.endsWith(x)) || n.includes(".part-Frag")) continue;
    if (n.endsWith(".comments.json")) {
      comments.push(join(out, n));
      continue;
    }
    const isInfo = tool === "yt-dlp" ? n.endsWith(".info.json") : n.endsWith(".json");
    (isInfo ? infos : files).push(join(out, n));
  }
  const meta: Record<string, unknown> = { files, infoJson: infos, comments, tool, toolVersion: version, partial: false };
  if (p.includeComments && tool !== "yt-dlp") meta.commentsUnsupported = true;
  const signedIn = !!p.cookiesFromBrowser && !(NO_COOKIES_RE.test(r.stdout) || NO_COOKIES_RE.test(r.stderr) || NOT_SIGNED_IN_RE.test(r.stderr));
  if (p.cookiesFromBrowser && !signedIn) meta.signInNotUsed = true;
  const unread = isList && r.code === 0 && (posts === undefined || SHORT_LIST_RE.test(r.stderr));
  const refused = tool === "gallery-dl" && !files.length && !infos.length && downloaderLines(r.stderr).some((l) => GDL_ERROR_RE.test(l));
  if (r.code !== 0 || unread || refused) {
    const mapped = unread ? "EXTRACTOR_ERROR" : mapError(r.stderr, signedIn);
    const code = tool === "yt-dlp" && mapped === "EXTRACTOR_ERROR" && LIMITED_WARNING_RE.test(r.stderr) ? "RATE_LIMITED" : mapped;
    if (!downloadKept(tool, p, code, files, infos, posts)) {
      // ffmpeg went away while the job ran, or no ready-made file is offered without it: named as the missing tool.
      if (code === "TOOL_NOT_INSTALLED" || (!ffmpeg && !p.quality && r.stderr.includes("Requested format is not available"))) return { status: "failed", error: { code: "TOOL_NOT_INSTALLED", message: "ffmpeg is not installed", tool: "ffmpeg" } };
      const reason = platformReason(r.stderr, code);
      const detail = downloaderLines(r.stderr.trim()).slice(-20).join("\n").replace(URL_RE, (u) => u.split(/[?#]/)[0]!);
      return { status: "failed", error: { code, message: `${tool} failed (${code})`, detail, ...(reason ? { platformReason: reason } : {}) } };
    }
    Object.assign(meta, { partial: true, errorCode: code, errorDetail: "redacted" });
  } else if (tool === "gallery-dl" && !enumeration && files.length && MISSING_MEDIA_RE.test(r.stderr)) Object.assign(meta, { partial: true, errorCode: "MEDIA_MISSING" });
  return { status: "done", result: { output: out, meta } };
}

/** The stand-in transcriber's two texts. */
const TRANSCRIPT_TEXTS = {
  "segments.json": JSON.stringify([
    { start: 0, end: 2, text: "Welcome to the market.", lang: "en", avgLogprob: -0.2, noSpeechProb: 0.01, compressionRatio: 1.2, flags: [] },
    { start: 2, end: 4, text: "Thanks for watching!", lang: "en", avgLogprob: -1.4, noSpeechProb: 0.9, compressionRatio: 1.1, flags: ["outside-speech", "stock-phrase"] },
  ]),
  "transcript.vtt":
    "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the market.\n\nNOTE flags: outside-speech, stock-phrase\n\n00:00:02.000 --> 00:00:04.000\nThanks for watching!\n",
};

/**
 * The stand-in transcriber: writes its two files into its output folder; with `inMemory` (FR-825 point 4) and a job
 * that asks for its text (`params.returnText`), writes nothing and hands the two texts over in its result.
 */
async function runTranscribe(body: SubmittedJob, inMemory: boolean): Promise<Record<string, unknown>> {
  const out = body.output;
  const model = (body.params.model as string | undefined) ?? "large-v3";
  const meta = { model, detectedLanguages: ["en"], durationSec: 4, flaggedCount: 1 };
  if (inMemory && body.params.returnText === true) return { status: "done", result: { output: out, meta, texts: { ...TRANSCRIPT_TEXTS } } };
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "segments.json"), TRANSCRIPT_TEXTS["segments.json"]);
  await writeFile(join(out, "transcript.vtt"), TRANSCRIPT_TEXTS["transcript.vtt"]);
  return { status: "done", result: { output: out, meta } };
}

/** Starts the stand-in worker on 127.0.0.1 (random port). */
export async function startToolWorker(
  opts: {
    beforeCapture?: (job: SubmittedJob) => void | Promise<void>;
    missing?: string[];
    /** Whether the stand-in finds ffmpeg (default true), as the worker looks it up for each yt-dlp job. */
    ffmpeg?: boolean;
    /** FR-825 point 4: a transcription that asks for its text (`returnText`) gets it in its result, no file written (default false). */
    textInMemory?: boolean;
  } = {},
): Promise<ToolWorker> {
  const jobs = new Map<string, { type: string; final: Record<string, unknown> }>();
  const submitted: SubmittedJob[] = [];
  let n = 0;
  let active = 0;
  const state = { maxConcurrent: 0 };
  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${STUB_TOKEN}`) return send(401, { error: { code: "UNAUTHORIZED", message: "no" } });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.method === "POST" && req.url === "/jobs") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as SubmittedJob;
      submitted.push(body);
      const id = `j${++n}`;
      active++;
      state.maxConcurrent = Math.max(state.maxConcurrent, active);
      let final: Record<string, unknown>;
      try {
        if (body.type === "capture.download") await opts.beforeCapture?.(body);
        // As the Python worker: a job whose optional tool is missing fails naming it (Task 48a).
        const tool =
          body.type === "capture.download" ? (body.params.tool === "gallery-dl" ? "image-downloader" : "video-downloader") : body.type === "audio.transcribe" ? `speech-${String(body.params.model ?? "large-v3")}` : "";
        if (tool && opts.missing?.includes(tool)) final = { status: "failed", error: { code: "TOOL_NOT_INSTALLED", message: `${tool} is not installed`, tool } };
        else final = body.type === "capture.download" ? await runCapture(body, opts.ffmpeg !== false) : body.type === "audio.transcribe" ? await runTranscribe(body, opts.textInMemory === true) : { status: "failed", error: { code: "UNSUPPORTED", message: "stub" } };
      } catch (err) {
        final = { status: "failed", error: { code: "STUB_ERROR", message: String(err) } };
      } finally {
        active--;
      }
      jobs.set(id, { type: body.type, final });
      return send(202, { id });
    }
    const m = /^\/jobs\/([^/]+)$/.exec(req.url ?? "");
    const job = m ? jobs.get(m[1]!) : undefined;
    if (!job) return send(404, { error: { code: "NOT_FOUND", message: "no" } });
    return send(200, { id: m![1], type: job.type, progress: 1, ...job.final });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token: STUB_TOKEN,
    submitted,
    get maxConcurrent() {
      return state.maxConcurrent;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
