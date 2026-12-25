/**
 * Test-only (imported by tests alone): made-up photos whose place block has the forms real cameras write (FR-1106).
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

export interface PlaceBlock {
  lat?: Dms;
  latRef?: "N" | "S";
  lon?: Dms;
  lonRef?: "E" | "W";
  /** Altitude, time stamp and date stamp too. */
  timeAndAltitude?: boolean;
}

/** 51 degrees 25.4903 minutes and 0 degrees 40.4137 minutes, the seconds written as 0/0: the block of the real photo. */
export const HALF_LAT: Dms = [[51, 1], [254903, 10000], [0, 0]];
export const HALF_LON: Dms = [[0, 1], [404137, 10000], [0, 0]];
export const HALF_PLACE: PlaceBlock = { lat: HALF_LAT, latRef: "N", lon: HALF_LON, lonRef: "W" };

/** The photo's bytes; without `place`, a photo with no place block. `word` makes the bytes differ. */
export function placePhoto(place?: PlaceBlock, word = "photo"): Buffer {
  const pixels = Buffer.alloc(16, 128);
  const placeAt = 8 + pixels.length;
  const gps: Entry[] = [[0, 1, 4, Buffer.from([2, 2, 0, 0])]];
  if (place?.latRef) gps.push([1, 2, 2, ascii(place.latRef)]);
  if (place?.lat) gps.push([2, 5, place.lat.length, rationals(place.lat)]);
  if (place?.lonRef) gps.push([3, 2, 2, ascii(place.lonRef)]);
  if (place?.lon) gps.push([4, 5, place.lon.length, rationals(place.lon)]);
  if (place?.timeAndAltitude) {
    gps.push([5, 1, 1, Buffer.from([0])], [6, 5, 1, rationals([[120, 1]])]);
    gps.push([7, 5, 3, rationals([[10, 1], [20, 1], [30, 1]])], [29, 2, 11, ascii("2024:07:14")]);
  }
  const block = place ? directory(gps, placeAt) : Buffer.alloc(0);
  const mainAt = placeAt + block.length;
  const text = (tag: number, s: string): Entry => [tag, 2, s.length + 1, ascii(s)];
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
      ...(place ? [[0x8825, 4, 1, u32(placeAt)] as Entry] : []),
    ],
    mainAt,
  );
  return Buffer.concat([Buffer.from("II*\0", "latin1"), u32(mainAt), pixels, block, main]);
}
