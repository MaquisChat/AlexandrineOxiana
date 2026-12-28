/**
 * Images and video through exiftool-vendored (spec 5.3): capture time and its offset, device,
 * lens, raw GPS, duration, size and the Apple content identifier (Live Photo pairing).
 *
 * One ExifTool process pool per process, created on first use; `shutdownExif()` ends it (call it
 * on shutdown, and in tests' afterAll) so no exiftool processes outlive their user.
 * GPS stays raw here: coarsening or stripping is a governance decision made when storing and
 * exporting (spec 5.3, Task 15 image proxies).
 */
import { ExifTool, type Tags } from "exiftool-vendored";
import { clean } from "./names.js";
import type { MediaMetadata, RawExtract } from "./types.js";

let instance: ExifTool | undefined;

/** exiftool's limit for one file (FR-785): for the tags asked here it reads about 20 MB of a video whatever its size, so 30 s cut
 * any drive slower than about 0.7 MB/s; 120 s lets a drive four times slower through. A stop (a lock, a close, a cancel) still lets go of a source file's read at once. */
export const EXIFTOOL_TASK_TIMEOUT_MS = 120_000;

function exiftool(): ExifTool {
  // geolocation off: no reverse lookups. The reader still guesses a time zone, from the place or from a second time;
  // `mediaFromTags` leaves such a guess out.
  instance ??= new ExifTool({ maxProcs: 2, geolocation: false, taskTimeoutMillis: EXIFTOOL_TASK_TIMEOUT_MS });
  return instance;
}

/** Ends the ExifTool processes (a no-op when none were started). */
export async function shutdownExif(): Promise<void> {
  const et = instance;
  instance = undefined;
  if (et) await et.end();
}

interface DateLike {
  toISOString?: () => string | undefined;
  rawValue?: string;
  hasZone?: boolean;
  inferredZone?: boolean;
  tzoffsetMinutes?: number;
}

const OFFSET_RE = /^[+-]\d{2}:\d{2}$/u;

function offsetOf(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const a = Math.abs(minutes);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

/** Whether an ISO time's year can be a capture time's: 1900 to next year. Anything else is a damaged or empty entry (a real film says 40096, FR-1058). */
function likelyYear(iso: string): boolean {
  const year = /^(\d{4})-/u.exec(iso)?.[1];
  return year !== undefined && Number(year) >= 1900 && Number(year) <= new Date().getUTCFullYear() + 1;
}

/** ISO text of an ExifTool date, plus its zone when the file states one (not inferred). */
function dateOf(v: unknown): { iso: string; zone?: string } | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "string") {
    const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/u.exec(v.trim());
    if (!m || m[1] === "0000") return undefined;
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}${m[7] ?? ""}${m[8] ?? ""}`;
    return { iso, ...(m[8] && m[8] !== "Z" ? { zone: m[8] } : {}) };
  }
  if (typeof v === "object") {
    const d = v as DateLike;
    const iso = d.toISOString?.();
    if (!iso) return undefined;
    const stated = d.hasZone && !d.inferredZone && typeof d.tzoffsetMinutes === "number";
    return { iso, ...(stated ? { zone: offsetOf(d.tzoffsetMinutes!) } : {}) };
  }
  return undefined;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);
const text = (v: unknown): string | undefined => (typeof v === "string" && clean(v) ? clean(v) : undefined);

/** Tags (as exiftool-vendored names them, without group) that name a place without coordinates (R85). */
const PLACE_TAG = /^(?:City|Sub-?location|Province-?State|State|Country|Country-PrimaryLocationName|CountryCode|Location|LocationName|LocationCreated\w*|LocationShown\w*)$/u;

/** The tags that name the file's own place in numbers: latitude, longitude, or both in one position (FR-1106). */
const COORDINATE_TAGS = ["GPSLatitude", "GPSLongitude", "GPSPosition", "GPSCoordinates"] as const;
/** The tags that name the place a photo shows (its destination). A place too, never the one where the photo was taken (FR-1136). */
const DESTINATION_TAGS = ["GPSDestLatitude", "GPSDestLongitude"] as const;

/** Whether a tag's value has a number other than 0 in it. */
const namesNumber = (v: unknown): boolean => /[1-9]/u.test(String(v ?? ""));

/** `tzSource` when the zone is one that the file states in an entry of its own; every other source is a guess of the reader's. */
const STATED_ZONE = /^(?:TimeZone|TimeZoneOffset|OffsetTimeOriginal|OffsetTimeDigitized)(?: |$)/u;
/** The same for the time of the last change: the zone of another time says nothing about it, the camera's own clock does. */
const STATED_ZONE_OF_CHANGE = /^(?:TimeZone|TimeZoneOffset)(?: |$)/u;

/** Maps ExifTool tags to MediaMetadata (pure; exported for tests). */
export function mediaFromTags(t: Partial<Tags> & Record<string, unknown>): MediaMetadata {
  const m: MediaMetadata = {};
  // Capture time: EXIF original, then a film's time of filming (QuickTime CreationDate, when it states its zone:
  // CreateDate and MediaCreateDate are when that file was written, on a copied or converted film a later day, FR-1058),
  // then creation (a photo's CreationDate is another program's entry and keeps its later place), then the IFD0 date (on files straight from a camera, such as many DNGs, that is the capture time).
  const creation: unknown = t.CreationDate;
  const isPhoto = String(t.MIMEType ?? "").startsWith("image/");
  const filmedInZone = !isPhoto && /(?:Z|[+-]\d{2}:\d{2})$/u.test(dateOf(creation)?.iso ?? "") && !(creation as DateLike).inferredZone ? creation : undefined;
  const candidates: Array<[unknown, NonNullable<MediaMetadata["capturedAtSource"]>]> = [
    [t.SubSecDateTimeOriginal, "original"],
    [t.DateTimeOriginal, "original"],
    [filmedInZone, "created"],
    [t.SubSecCreateDate, "created"],
    [t.CreateDate, "created"],
    [t.CreationDate, "created"],
    [t.MediaCreateDate, "created"],
    [t.ModifyDate, "modified"],
  ];
  let captured: { iso: string; zone?: string } | undefined;
  let from: unknown;
  for (const [v, source] of candidates) {
    captured = dateOf(v);
    if (captured && !likelyYear(captured.iso)) captured = undefined; // the next time may be a good one
    if (captured) {
      from = v;
      m.capturedAtSource = source;
      break;
    }
  }
  // A guessed zone is left out, the local time stays (FR-1058). Not for films: their times are world time by the
  // standard, and the reader has moved them into the guessed zone, so without it the moment would be lost.
  const changed = m.capturedAtSource === "modified";
  const guessed = (from as DateLike | undefined)?.inferredZone === true && !(changed ? STATED_ZONE_OF_CHANGE : STATED_ZONE).test(String(t.tzSource ?? "")) && !String(t.MIMEType ?? "").startsWith("video/");
  if (captured) m.capturedAt = guessed ? captured.iso.replace(/(?:Z|[+-]\d{2}:\d{2})$/u, "") : captured.iso;
  // The zone that a CreationDate states goes only beside it; the original time's zone beside every time but the last change.
  const offset = text(t.OffsetTimeOriginal);
  if (from !== undefined && from === creation && captured?.zone) {
    m.tzOffset = captured.zone;
  } else if (!changed && offset && OFFSET_RE.test(offset)) m.tzOffset = offset;

  const make = text(t.Make);
  const model = text(t.Model);
  const device = make && model ? (model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`) : (model ?? make);
  if (device) m.device = device;
  if (model) m.model = model;
  const lens = text(t.LensModel);
  if (lens) m.lens = lens;

  let lat = num(t.GPSLatitude);
  let lon = num(t.GPSLongitude);
  const inRange = lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  // A place that is named but gives no two numbers in their ranges is unread, never "no place" (FR-1106).
  if (!inRange && COORDINATE_TAGS.some((k) => t[k] !== undefined && t[k] !== null)) m.placeUnread = true;
  if (inRange && lat !== undefined && lon !== undefined && !(lat === 0 && lon === 0)) {
    if (lat > 0 && /^S/iu.test(String(t.GPSLatitudeRef ?? ""))) lat = -lat;
    if (lon > 0 && /^W/iu.test(String(t.GPSLongitudeRef ?? ""))) lon = -lon;
    const alt = num(t.GPSAltitude);
    m.gps = { lat, lon, ...(alt !== undefined ? { alt } : {}) };
  }

  for (const [k, v] of Object.entries(t)) {
    if (PLACE_TAG.test(k) && ((typeof v === "string" && v.trim() !== "") || (Array.isArray(v) && v.length > 0) || (typeof v === "object" && v !== null && !Array.isArray(v)))) {
      m.locationText = true;
      break;
    }
  }

  // A destination alone is a place that is named, not the file's own: kept as "there is one", without its numbers (FR-1136).
  if (!m.gps && DESTINATION_TAGS.some((k) => namesNumber(t[k]))) m.locationText = true;

  const duration = num(t.Duration);
  if (duration !== undefined && duration > 0) m.durationSec = duration;
  const width = num(t.ImageWidth);
  const height = num(t.ImageHeight);
  if (width) m.width = width;
  if (height) m.height = height;
  const cid = text(t.ContentIdentifier) ?? text((t as Record<string, unknown>)["com.apple.quicktime.content.identifier"]);
  if (cid) m.contentIdentifier = cid;
  return m;
}

/** What one tag of `readCoordinates` holds: no number at all, a readable 0 (0/0 for a position), or anything else. */
function coordinateState(key: string, { val, rat }: { val?: unknown; rat?: unknown }): "nothing" | "zero" | "place" {
  const said = String(val ?? "").trim();
  if (/:GPS(?:Coordinates|Position)$/u.test(key)) {
    const [lat, lon] = said.split(/\s+/u);
    if (num(lat) === 0 && num(lon) === 0) return "zero";
    return /\d/u.test(said) ? "place" : "nothing";
  }
  if (num(said) === 0) return "zero";
  // The fractions as they stand in the file, "51/1 254903/10000 0/0": one with a denominator of 0 holds no number.
  if (typeof rat === "string") return rat.split(" ").every((r) => r.endsWith("/0")) ? "nothing" : "place";
  // XMP holds the place as text; an empty value counts as no number once that text was looked at (`xmpHoldsNoNumber`).
  return said === "" && key.startsWith("XMP") ? "nothing" : "place";
}

type Coordinates = Record<string, { val?: unknown; rat?: unknown }>;

/** Whether exiftool-vendored took the GPS tags away (it does for a place that is out of range or 0/0) and left only a warning. */
const gpsTagsDropped = (tags: Record<string, unknown>): boolean =>
  !COORDINATE_TAGS.some((k) => tags[k] !== undefined) && Array.isArray(tags.warnings) && tags.warnings.some((w) => /GPSL(?:atitude|ongitude)/u.test(String(w)));

/**
 * Whether the file holds a place that could not be read (FR-1106). The tool's first answer cannot tell: it gives the same
 * empty value for a half-filled place and for one whose parts are all 0/0 (a camera without a position fix), and 0 for
 * either with a reference S or W; and exiftool-vendored takes every GPS tag away when it finds the place out of range or
 * 0/0, and leaves only a warning. So the coordinates are read again as they are in the file. No place: they hold no number
 * at all, or are really 0/0. A second reading that fails, or shows none of them, counts as unread (fail closed).
 */
async function placeUnreadIn(path: string, tags: Record<string, unknown>, placeUnread: boolean): Promise<boolean> {
  const dropped = gpsTagsDropped(tags);
  if (!placeUnread && !dropped) return false;
  return holdsUnreadNumber(path, COORDINATE_TAGS, await readCoordinates(path, COORDINATE_TAGS), dropped);
}

/**
 * The second look itself, at what was read again of `names`. `zeroIsNone`: the first answer had no number but 0 in them, so
 * a file that shows only 0 holds no place.
 */
async function holdsUnreadNumber(path: string, names: typeof COORDINATE_TAGS | typeof DESTINATION_TAGS, again: Coordinates | null, zeroIsNone: boolean): Promise<boolean> {
  const found = Object.entries(again ?? {});
  // The tool's own Composite values are made from the others: their 0 or empty value says nothing, any other number does.
  if (found.some(([k, t]) => k.startsWith("Composite:") && numbersIn(String(t.val ?? "")).some((n) => n !== 0))) return true;
  const emptyXmp = found.filter(([k, t]) => k.startsWith("XMP") && String(t.val ?? "").trim() === "").length;
  if (emptyXmp > 0 && !(await xmpHoldsNoNumber(path, emptyXmp, names === DESTINATION_TAGS))) return true;
  const states = new Set(found.filter(([k]) => !k.startsWith("Composite:")).map(([k, t]) => coordinateState(k, t)));
  if (states.size === 0) return !zeroIsNone || found.length === 0;
  if (states.size > 1) return true;
  return states.has("place") || (states.has("zero") && !zeroIsNone);
}

/**
 * What a file without a place of its own says of a destination that the first answer does not give in numbers (FR-1136): as
 * for its own place, the tool gives nothing, or 0, for one it cannot read; and where the wrapper took the GPS tags away
 * because the own place is 0/0, it took the destination too, even a good one. A second reading that fails counts as unread.
 */
async function destinationIn(path: string, tags: Record<string, unknown>): Promise<"none" | "place" | "unread"> {
  if (!gpsTagsDropped(tags) && !DESTINATION_TAGS.some((k) => tags[k] !== undefined && tags[k] !== null)) return "none";
  const again = await readCoordinates(path, DESTINATION_TAGS);
  if (again && Object.keys(again).length === 0) return "none";
  if (again && Object.values(again).some((t) => namesNumber(t.val))) return "place";
  return (await holdsUnreadNumber(path, DESTINATION_TAGS, again, true)) ? "unread" : "none";
}

/**
 * Whether a 0 of the tool stands for a value the file does not hold: it makes 0 of an empty value with the reference S or W,
 * and exiftool-vendored then writes N or E for it, so the reference cannot tell (FR-1136). So the file has an entry for the
 * axis without a number, and none that is 0 (a tiny number counts as 0: the wrapper rounds to six decimals). A film's own
 * place, and one that only the tool's own Composite values give, has no entry for the axis alone; the points of its track
 * are numbers. A second reading that fails cannot confirm the 0 (fail closed).
 */
async function zeroIsMadeUp(path: string, gps: { lat: number; lon: number }): Promise<boolean> {
  if ((gps.lat === 0) === (gps.lon === 0)) return false;
  const found = await readCoordinates(path, COORDINATE_TAGS);
  if (!found) return true;
  const axis = gps.lat === 0 ? ":GPSLatitude" : ":GPSLongitude";
  const own = Object.entries(found).filter(([k]) => k.endsWith(axis) && !k.startsWith("Composite:")).map(([, { val }]) => num(val));
  return own.includes(undefined) && !own.some((n) => n !== undefined && Math.abs(n) < 1e-6);
}

/**
 * The tool's warnings that say that the EXIF place block, or an entry in it, is damaged (FR-1136), such as "Bad GPS directory",
 * "Bad GPSInfo SubDirectory start", "Suspicious GPS offset for GPSLatitude", "Error reading value for GPS entry 2, ID 0x0002
 * GPSLatitude" and "Wrong format (string) for IFD0 0x8825 GPSInfo". A block that is named twice was read the first time.
 */
const PLACE_BLOCK_DAMAGED =
  /^(?:\[minor\] )?(?:(?:Bad|Illegal|Suspicious|Ignoring(?: \d+)?) GPS(?:Info)? |(?:Bad|Error|Invalid|Suspicious|Wrong) .*\bfor (?:GPS |.*\bGPSInfo$)|GPS pointer references previous (?!GPS ))/iu;

/**
 * Whether the file's place block is damaged (asked when no coordinate was read): the tool then leaves out what it cannot read
 * and only warns. A first answer has just the first of the file's warnings, so a file with another one is asked for all of
 * them; a second reading that fails counts as damaged (fail closed).
 */
async function placeBlockDamaged(path: string, tags: Record<string, unknown>): Promise<boolean> {
  if (Array.isArray(tags.warnings) && tags.warnings.some((w) => PLACE_BLOCK_DAMAGED.test(String(w)))) return true;
  if (tags.Warning === undefined) return false;
  const all = await readWarnings(path);
  return !all || all.some((w) => PLACE_BLOCK_DAMAGED.test(w));
}

type ExifReader = (path: string) => Promise<unknown>;
let readerOverride: ExifReader | undefined;

/** Test-only (not exported from the package): replaces the exiftool read, e.g. to make it fail. */
export function setExifReaderForTests(reader: ExifReader | undefined): void {
  readerOverride = reader;
}

/**
 * A file exiftool could not read (error, timeout, helper failed to start) is reported as
 * `media: { readFailed: true }`, never as "no GPS": callers treat it as possibly located (R57).
 * exiftool-vendored resolves rather than rejects for a file it cannot parse, with `Error` and
 * `errors` set: that is a failed read too (R58); `warnings` alone are not.
 */
export async function extractExif(path: string, opts: { embedded?: boolean } = {}): Promise<RawExtract> {
  try {
    const read = (p: string) => (opts.embedded ? exiftool().read(p, { readArgs: ["-ee"] }) : exiftool().read(p));
    const tags = (await (readerOverride ?? read)(path)) as Partial<Tags> & Record<string, unknown>;
    const errors = tags.errors;
    if ((tags.Error != null && String(tags.Error).trim() !== "") || (Array.isArray(errors) && errors.length > 0)) return { media: { readFailed: true } };
    const media = mediaFromTags(tags);
    const { placeUnread, ...rest } = media;
    if (rest.gps && (await zeroIsMadeUp(path, rest.gps))) {
      const { gps: _madeUp, ...others } = rest;
      return { media: { ...others, placeUnread: true } };
    }
    const unread: RawExtract = { media: { ...rest, placeUnread: true } };
    if (await placeUnreadIn(path, tags, placeUnread === true)) return unread;
    if (rest.gps || rest.locationText) return { media: rest };
    if (await placeBlockDamaged(path, tags)) return unread;
    const destination = await destinationIn(path, tags);
    if (destination === "unread") return unread;
    return { media: destination === "place" ? { ...rest, locationText: true } : rest };
  } catch {
    return { media: { readFailed: true } };
  }
}

// ---------- location verification of derived copies (R83, R85) ----------

/** Whether a tag name (without its group) holds a location: GPS, ISO 6709, QuickTime and XMP locations, IPTC/XMP place names. */
const isLocationTag = (tag: string) => /GPS|Location|ISO6709|xyz|GeoTag|City|Province|Sub-?location|Country/iu.test(tag) || tag === "State";
/** Tags that only describe the file or ExifTool itself. */
const NOT_METADATA = /^(?:File|System|ExifTool|SourceFile)(?::|$)/u;
/** Tags holding a single latitude or longitude value. */
const COORDINATE_TAG = /(?:Latitude|Longitude)$/u;
/** Tags holding a position string ("40.7 -74.0 0", "+40.7-074.0/", "Lat=40.70000 Lon=-74.00000 Alt=0.00 ..."). */
const POSITION_TAG = /GPSCoordinates|GPSPosition|ISO6709|^Location(?:Information)?$|xyz/iu;
/** Housekeeping the worker writes with a coarsened position. */
const HARMLESS_TAG = /(?:Ref|VersionID)$/u;
/** How far a coarsened value may be from one decimal (DMS rationals written by the worker round-trip within 1e-6°). */
const COARSE_TOLERANCE = 1e-4;

/**
 * Every location tag of a file, by "Group:Tag" (ExifTool -G1 -a -n -ee: embedded documents and
 * timed tracks included), or null when it cannot be read.
 */
export async function readLocationTags(path: string): Promise<Record<string, unknown> | null> {
  let tags: Record<string, unknown>;
  try {
    tags = (await exiftool().readRaw(path, { readArgs: ["-G1", "-a", "-n", "-ee"] })) as unknown as Record<string, unknown>;
  } catch {
    return null;
  }
  const errors = tags.errors;
  if ((tags["ExifTool:Error"] != null && String(tags["ExifTool:Error"]).trim() !== "") || (Array.isArray(errors) && errors.length > 0)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(tags)) if (!NOT_METADATA.test(k) && isLocationTag(k.slice(k.indexOf(":") + 1))) out[k] = v;
  return out;
}

/**
 * Every tag of a file named in `names` (coordinates) with its value and, for an EXIF place, the fractions as they stand in the file (`rat`),
 * or null when it cannot be read. The groups 3 and 4 in the names keep the points of a track and repeated tags apart.
 */
async function readCoordinates(path: string, names: readonly string[]): Promise<Coordinates | null> {
  try {
    const readArgs = ["-G1:3:4", "-a", "-n", "-ee", "-l", "-api", "SaveBin", ...names.map((t) => `-${t}`), "-Error"];
    const tags = (await exiftool().readRaw(path, { readArgs })) as unknown as Record<string, unknown>;
    if ((Array.isArray(tags.errors) && tags.errors.length > 0) || Object.keys(tags).some((k) => /(?:^|:)Error$/u.test(k))) return null;
    return Object.fromEntries(Object.entries(tags).filter(([k]) => names.some((t) => k.endsWith(`:${t}`)))) as Coordinates;
  } catch {
    return null;
  }
}

/**
 * Every warning of the tool about a file, or null when it cannot be read. Without -ee, also for a film or a recording, whose first reading
 * has it: a long film's timed samples took most of a minute, and the place block of the file itself gives its warning without them.
 */
async function readWarnings(path: string): Promise<string[] | null> {
  try {
    const tags = (await exiftool().readRaw(path, { readArgs: ["-G1:3:4", "-a", "-Warning", "-Error"] })) as unknown as Record<string, unknown>;
    if ((Array.isArray(tags.errors) && tags.errors.length > 0) || Object.keys(tags).some((k) => /(?:^|:)Error$/u.test(k))) return null;
    return Object.entries(tags).filter(([k]) => k.endsWith(":Warning")).map(([, v]) => String(v));
  } catch {
    return null;
  }
}

/**
 * Whether the file's XMP, as it is written there, holds no digit in any latitude or longitude (of its own place or of its destination). The tool gives an empty value
 * also for "51 25.4903 undef": it drops the whole text for the word undef or inf. `empty` is how many empty values it gave;
 * XMP that cannot be read as text, or shows fewer coordinates than that, may hold a number (fail closed).
 */
async function xmpHoldsNoNumber(path: string, empty: number, destination: boolean): Promise<boolean> {
  try {
    const tags = (await exiftool().readRaw(path, { readArgs: ["-G1:3:4", "-a", "-ee", "-b", "-XMP"] })) as unknown as Record<string, unknown>;
    const xmp = Object.entries(tags).filter(([k]) => k.endsWith(":XMP")).map(([, v]) => String(v)).join("\n");
    // As an attribute (exif:GPSLatitude="...") or as an element (<exif:GPSLatitude>...</exif:GPSLatitude>). A drone writes
    // Gps for GPS, and one maker Longtitude.
    const name = destination ? "GPSDestL(?:at|ong)itude" : "GPSL(?:at|ongt?)itude";
    const written = new RegExp(String.raw`:${name}\s*=\s*(?:"([^"]*)"|'([^']*)')|<([^\s<>/]*:${name})((?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/(?=\3\s*>)))`, "giu");
    const said = [...xmp.matchAll(written)];
    // Of an element everything counts but its own name, which may have a digit in its prefix. A digit is one in any alphabet.
    return said.length >= empty && !said.some((m) => /\p{Nd}/u.test(m[1] ?? m[2] ?? m[4] ?? m[0]));
  } catch {
    return false;
  }
}

const isCoarse = (v: number) => Number.isFinite(v) && Math.abs(v * 10 - Math.round(v * 10)) <= COARSE_TOLERANCE * 10;
const PLAIN_NUMBER = /^\s*[+-]?\d+(?:\.\d+)?\s*$/u;

/** The numbers in a position string, in order. */
function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/[+-]?\d+(?:\.\d+)?/gu)) out.push(Number(m[0]));
  return out;
}

/**
 * Whether a derived copy's location metadata matches the project's rule (R83, R85), re-read from
 * the file itself: `strip` → no location tag at all (GPS, QuickTime/XMP locations, place names);
 * `coarsen` → only what the worker writes: latitude and longitude rounded to one decimal (as
 * numbers or position strings, any third coordinate 0) and their refs/version, nothing else
 * (no altitude, time stamps, speed, track, direction or place names); `keep` → anything. A file
 * whose metadata cannot be read does not match (except under `keep`). The reason names tags, never values.
 */
export async function checkProxyLocation(path: string, mode: "keep" | "coarsen" | "strip"): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (mode === "keep") return { ok: true };
  const tags = await readLocationTags(path);
  if (!tags) return { ok: false, reason: "the copy's metadata could not be read" };
  return locationTagsMatch(tags, mode);
}

/** The rule of `checkProxyLocation` on location tags already read ("Group:Tag" → value, ExifTool -n). Pure. */
export function locationTagsMatch(tags: Record<string, unknown>, mode: "keep" | "coarsen" | "strip"): { ok: true } | { ok: false; reason: string } {
  if (mode === "keep") return { ok: true };
  const located = Object.keys(tags).filter((k) => isLocationTag(k.slice(k.indexOf(":") + 1)));
  if (mode === "strip") return located.length ? { ok: false, reason: `the copy still has location tags (${located.slice(0, 5).join(", ")})` } : { ok: true };
  for (const k of located) {
    const v = tags[k];
    const tag = k.slice(k.indexOf(":") + 1);
    const bad = { ok: false as const, reason: `${k} is not allowed in a coarsened copy` };
    if (HARMLESS_TAG.test(tag)) continue;
    if (COORDINATE_TAG.test(tag)) {
      // One plain decimal number (ExifTool -n); anything else (e.g. "40,42.768N") is not understood: fail closed.
      const n = typeof v === "number" ? v : PLAIN_NUMBER.test(String(v)) ? Number(v) : undefined;
      if (n === undefined || !isCoarse(n)) return bad;
    } else if (/Altitude$/u.test(tag)) {
      // A derived altitude of 0 (from a position's third coordinate) is no location detail.
      const n = typeof v === "number" ? v : PLAIN_NUMBER.test(String(v)) ? Number(v) : undefined;
      if (n !== 0) return bad;
    } else if (POSITION_TAG.test(tag)) {
      const text = String(v);
      let nums: number[];
      if (/Lat=|Lon=/u.test(text)) {
        // QuickTime 'loci' as ExifTool prints it: "... Lat=40.70000 Lon=-74.00000 Alt=0.00 ..."
        const field = (name: "Lat" | "Lon" | "Alt") => {
          const m = new RegExp(`(?:^|\\s)${name}=([+-]?\\d+(?:\\.\\d+)?)`, "u").exec(text);
          return m ? Number(m[1]) : undefined;
        };
        const lat = field("Lat");
        const lon = field("Lon");
        const alt = field("Alt");
        if (lat === undefined || lon === undefined) return bad;
        nums = [lat, lon, ...(alt !== undefined ? [alt] : [])];
      } else nums = numbersIn(text);
      if (nums.length < 2 || !isCoarse(nums[0]!) || !isCoarse(nums[1]!)) return bad;
      if (nums.slice(2).some((x) => x !== 0)) return bad;
    } else {
      // Anything else location-named (time stamps, speed, track, direction, accuracy, place names) is never written by the worker.
      return bad;
    }
  }
  return { ok: true };
}
