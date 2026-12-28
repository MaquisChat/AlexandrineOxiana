/**
 * Test-only (imported by tests alone): made-up photos, films and recordings whose place has the forms real devices write (FR-1106).
 * No foreign photo is kept: a 4x4 grey TIFF is built with the given entries of the EXIF GPS block.
 */
const u16 = (n: number) => Buffer.from([n & 0xff, (n >> 8) & 0xff]);
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const ascii = (s: string) => Buffer.from(`${s}\0`, "latin1");

/** One entry of a TIFF directory: tag, type, count, data. */
type Entry = [tag: number, type: number, count: number, data: Buffer];

function directory(entries: Entry[], offset: number): Buffer {
  const sorted = [...entries].sort((a, b) => a[0] - b[0]);
  const headLength = 2 + sorted.length * 12 + 4;
  const rows: Buffer[] = [u16(sorted.length)];
  const extra: Buffer[] = [];
  let dataAt = offset + headLength;
  for (const [tag, type, count, data] of sorted) {
    const padded = Buffer.concat([data, Buffer.alloc(data.length <= 4 ? 4 - data.length : data.length % 2)]);
    rows.push(u16(tag), u16(type), u32(count), data.length <= 4 ? padded : u32(dataAt));
    if (data.length > 4) {
      extra.push(padded);
      dataAt += padded.length;
    }
  }
  return Buffer.concat([...rows, u32(0), ...extra]);
}

/** Degrees, minutes and seconds, each as numerator and denominator. */
export type Dms = Array<[number, number]>;
const rationals = (parts: Dms) => Buffer.concat(parts.flat().map(u32));

const coordinate = (tag: number, v: Dms | string): Entry => (typeof v === "string" ? [tag, 2, v.length + 1, ascii(v)] : [tag, 5, v.length, rationals(v)]);

export interface PlaceBlock {
  /** Text: written as text instead of fractions. */
  lat?: Dms | string;
  latRef?: "N" | "S" | "";
  lon?: Dms | string;
  lonRef?: "E" | "W" | "";
  /** The place the photo shows (the destination), each with its reference. */
  dest?: { lat?: Dms; latRef?: "N" | "S"; lon?: Dms; lonRef?: "E" | "W" };
  /** Altitude, time stamp and date stamp too. */
  timeAndAltitude?: boolean;
  /** A place in the photo's XMP too, as its text is written there. */
  xmp?: { lat: string; lon: string; /** Each in an element of its own instead of an attribute. */ elements?: boolean; /** In UTF-16. */ utf16?: boolean; /** The rest of the description as it is written, in place of all that. */ written?: string };
}

/** 51 degrees 25.4903 minutes and 0 degrees 40.4137 minutes, the seconds written as 0/0: the block of the real photo. */
export const HALF_LAT: Dms = [[51, 1], [254903, 10000], [0, 0]];
export const HALF_LON: Dms = [[0, 1], [404137, 10000], [0, 0]];
/** All parts 0/0, as a camera or phone without a position fix writes it. */
export const NOTHING: Dms = [[0, 0], [0, 0], [0, 0]];
export const HALF_PLACE: PlaceBlock = { lat: HALF_LAT, latRef: "N", lon: HALF_LON, lonRef: "W" };

/** The photo's bytes; without `place`, a photo with no place block. `word` makes the bytes differ. */
export function placePhoto(place?: PlaceBlock, word = "photo"): Buffer {
  const pixels = Buffer.alloc(16, 128);
  const placeAt = 8 + pixels.length;
  const gps: Entry[] = [[0, 1, 4, Buffer.from([2, 2, 0, 0])]];
  if (place?.latRef !== undefined) gps.push([1, 2, place.latRef.length + 1, ascii(place.latRef)]);
  if (place?.lat) gps.push(coordinate(2, place.lat));
  if (place?.lonRef !== undefined) gps.push([3, 2, place.lonRef.length + 1, ascii(place.lonRef)]);
  if (place?.lon) gps.push(coordinate(4, place.lon));
  if (place?.dest?.latRef) gps.push([19, 2, 2, ascii(place.dest.latRef)]);
  if (place?.dest?.lat) gps.push(coordinate(20, place.dest.lat));
  if (place?.dest?.lonRef) gps.push([21, 2, 2, ascii(place.dest.lonRef)]);
  if (place?.dest?.lon) gps.push(coordinate(22, place.dest.lon));
  if (place?.timeAndAltitude) {
    gps.push([5, 1, 1, Buffer.from([0])], [6, 5, 1, rationals([[120, 1]])]);
    gps.push([7, 5, 3, rationals([[10, 1], [20, 1], [30, 1]])], [29, 2, 11, ascii("2024:07:14")]);
  }
  const block = place ? directory(gps, placeAt) : Buffer.alloc(0);
  const mainAt = placeAt + block.length;
  const text = (tag: number, s: string): Entry => [tag, 2, s.length + 1, ascii(s)];
  const said = !place?.xmp
    ? ""
    : place.xmp.written !== undefined
      ? place.xmp.written
      : place.xmp.elements
      ? `><exif:GPSLatitude>${place.xmp.lat}</exif:GPSLatitude><exif:GPSLongitude>${place.xmp.lon}</exif:GPSLongitude></rdf:Description>`
      : ` exif:GPSLatitude="${place.xmp.lat}" exif:GPSLongitude="${place.xmp.lon}"/>`;
  const xmp = Buffer.from(
    place?.xmp
      ? `${place.xmp.utf16 ? `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>` : ""}<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/"${said}</rdf:RDF></x:xmpmeta>`
      : "",
    place?.xmp?.utf16 ? "utf16le" : "utf8",
  );
  const main = directory(
    [
      [256, 3, 1, u16(4)],
      [257, 3, 1, u16(4)],
      [258, 3, 1, u16(8)],
      [259, 3, 1, u16(1)],
      [262, 3, 1, u16(1)],
      text(270, word),
      text(271, "Canon"),
      text(272, "Canon EOS-1D Mark IV"),
      [273, 4, 1, u32(8)],
      [277, 3, 1, u16(1)],
      [278, 3, 1, u16(4)],
      [279, 4, 1, u32(pixels.length)],
      text(306, "2012:06:23 16:19:48"),
      ...(place?.xmp ? [[700, 1, xmp.length, xmp] as Entry] : []),
      ...(place ? [[0x8825, 4, 1, u32(placeAt)] as Entry] : []),
    ],
    mainAt,
  );
  return Buffer.concat([Buffer.from("II*\0", "latin1"), u32(mainAt), pixels, block, main]);
}

/** Where the entry of `tag` stands in the directory at `at` of a built photo. */
function entryAt(photo: Buffer, at: number, tag: number): number {
  for (let i = at + 2; i < at + 2 + photo.readUInt16LE(at) * 12; i += 12) if (photo.readUInt16LE(i) === tag) return i;
  throw new Error(`no entry ${tag}`);
}

/** How a file's place block can be damaged. The tool then gives a warning, and no coordinate or only one. */
export const DAMAGES = {
  "the count of its entries": (b: Buffer, gps: number) => b.writeUInt16LE(0xfff0, gps),
  "the kind of its first entry": (b: Buffer, gps: number) => b.writeUInt16LE(99, gps + 2 + 2),
  "the kind of both coordinates": (b: Buffer, gps: number) => [2, 4].forEach((tag) => b.writeUInt16LE(99, entryAt(b, gps, tag) + 2)),
  "the size of both coordinates": (b: Buffer, gps: number) => [2, 4].forEach((tag) => b.writeUInt32LE(0x7fffffff, entryAt(b, gps, tag) + 4)),
  "where the latitude stands, past the end": (b: Buffer, gps: number) => b.writeUInt32LE(0xffff00, entryAt(b, gps, 2) + 8),
  "where both coordinates stand, inside the block": (b: Buffer, gps: number) => [2, 4].forEach((tag) => b.writeUInt32LE(gps + 2, entryAt(b, gps, tag) + 8)),
  "where the block stands, past the end": (b: Buffer, _gps: number, main: number) => b.writeUInt32LE(0xffffff, entryAt(b, main, 0x8825) + 8),
  "where the block stands, at another one": (b: Buffer, _gps: number, main: number) => b.writeUInt32LE(main, entryAt(b, main, 0x8825) + 8),
  "the kind of the entry that names the block": (b: Buffer, _gps: number, main: number) => b.writeUInt16LE(2, entryAt(b, main, 0x8825) + 2),
  "the count of the entry that names the block, a small one": (b: Buffer, _gps: number, main: number) => b.writeUInt32LE(2, entryAt(b, main, 0x8825) + 4),
  "the count of the entry that names the block, a larger one": (b: Buffer, _gps: number, main: number) => b.writeUInt32LE(60, entryAt(b, main, 0x8825) + 4),
} satisfies Record<string, (photo: Buffer, gps: number, main: number) => void>;

/** A photo of `placePhoto` with its place block damaged in one way. */
export function damagedPhoto(photo: Buffer, damage: keyof typeof DAMAGES): Buffer {
  const b = Buffer.from(photo);
  const main = b.readUInt32LE(4);
  DAMAGES[damage](b, b.readUInt32LE(entryAt(b, main, 0x8825) + 8), main);
  return b;
}

/** The same photo with a fault that has nothing to do with a place: the kind of the entry of the date (it stands before the place block's). */
export function photoWithOtherFault(photo: Buffer): Buffer {
  const b = Buffer.from(photo);
  b.writeUInt16LE(99, entryAt(b, b.readUInt32LE(4), 306) + 2);
  return b;
}

/** The details of a built photo in a JPEG (with no picture in it). */
export function asJpeg(photo: Buffer): Buffer {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(photo.length + 8, 4);
  return Buffer.concat([head, Buffer.from("Exif\0\0", "latin1"), photo, Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])]);
}

const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
};
const be32 = (...ns: number[]) => {
  const b = Buffer.alloc(ns.length * 4);
  ns.forEach((n, i) => b.writeUInt32BE(n, i * 4));
  return b;
};

/** A text track with one sample for each line, as a dash camera writes its positions; the samples stand from `at` on. */
function textTrack(lines: string[], at: number): Buffer {
  const n = lines.length;
  return box(
    "trak",
    box("tkhd", be32(3, 0, 0, 1, 0, n * 600), Buffer.alloc(60)),
    box(
      "mdia",
      box("mdhd", be32(0, 0, 0, 600, n * 600, 0)),
      box("hdlr", be32(0), Buffer.from("mhlrtext", "latin1"), Buffer.alloc(13)),
      box(
        "minf",
        box(
          "stbl",
          box("stsd", be32(0, 1), box("text", be32(0, 1), Buffer.alloc(43))),
          box("stts", be32(0, 1, n, 600)),
          box("stsc", be32(0, 1, 1, n, 1)),
          box("stsz", be32(0, 0, n, ...lines.map((l) => l.length + 2))),
          box("stco", be32(0, 1, at)),
        ),
      ),
    ),
  );
}

/** A point of a recorded route (an NMEA line): 51 degrees 25.4903 minutes north, 13 degrees 24.1234 minutes east. */
export const ROUTE_POINT = "$GPRMC,102030.00,A,5125.4903,N,01324.1234,E,0.0,0.0,140724,,,A*57";
/** A point of a route written without a position fix: 0/0. */
export const ROUTE_POINT_ZERO = "$GPRMC,102030.00,A,0000.0000,N,00000.0000,E,0.0,0.0,140724,,,A*5A";

/**
 * A film (.mov) or a recording (.m4a) that states its position in one or more of the usual places: `keys`, `userData` (can hold several),
 * a `loci` box (latitude, longitude) and the points of a text `track` (NMEA lines); there is no picture and no sound in it.
 */
export function placeFilm(kind: "mov" | "m4a", place: { keys?: string; userData?: string | string[]; loci?: [number, number]; track?: string[] }): Buffer {
  const fixed = (v: number) => Math.round(v * 65536) >>> 0;
  const samples = place.track ? [box("mdat", ...place.track.map((l) => Buffer.from(`\0${String.fromCharCode(l.length)}${l}`, "latin1")))] : [];
  const name = Buffer.from("com.apple.quicktime.location.ISO6709", "latin1");
  return Buffer.concat([
    box("ftyp", Buffer.from(kind === "mov" ? "qt  " : "M4A ", "latin1"), be32(0), Buffer.from(kind === "mov" ? "qt  " : "M4A ", "latin1")),
    ...samples,
    box(
      "moov",
      box("mvhd", be32(0, 0, 0, 600, 600, 0x10000), Buffer.alloc(76)),
      ...(place.track ? [textTrack(place.track, 20 + 8)] : []), // after ftyp and the head of mdat
      ...(place.loci ? [box("udta", box("loci", be32(0), Buffer.from([0x15, 0xc7, 0, 0]), be32(fixed(place.loci[1]), fixed(place.loci[0]), 0), Buffer.from("earth\0\0", "latin1")))] : []),
      ...(place.userData === undefined ? [] : [box("udta", ...[place.userData].flat().map((said) => box("\u00a9xyz", Buffer.from([0, said.length, 0x15, 0xc7]), Buffer.from(said, "latin1"))))]),
      ...(place.keys === undefined
        ? []
        : [
            box(
              "meta",
              box("hdlr", be32(0, 0), Buffer.from("mdta", "latin1"), Buffer.alloc(13)),
              box("keys", be32(0, 1), box("mdta", name)),
              box("ilst", box("\0\0\0\u0001", box("data", be32(1, 0), Buffer.from(place.keys, "latin1")))),
            ),
          ]),
    ),
  ]);
}
