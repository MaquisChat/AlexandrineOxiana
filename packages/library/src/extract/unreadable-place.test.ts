/** FR-1106: a file that names a place the app cannot read counts as a file whose place could not be read, never as one without a place. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExifTool } from "exiftool-vendored";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { planProxies } from "../import/proxies.js";
import { locationUnread, mayHaveLocation } from "../import/resolve.js";
import { extractExif, setExifReaderForTests } from "./exif.js";
import { extractMetadata, mediaFromTags, shutdownExtractors } from "./index.js";
import { DAMAGES, HALF_LAT, HALF_LON, HALF_PLACE, NOTHING, ROUTE_POINT, ROUTE_POINT_ZERO, asJpeg, damagedPhoto, photoWithOtherFault, placeFilm, placePhoto, type Dms, type PlaceBlock } from "./place-testing.js";

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-place-"));
});
afterAll(async () => {
  await shutdownExtractors();
  await rm(tmp, { recursive: true, force: true });
});

const said = (media: ReturnType<typeof mediaFromTags>, mime = "image/jpeg") => ({ located: mayHaveLocation(mime, { media }), unread: locationUnread(mime, { media }) });
const UNREAD = { located: true, unread: true };
const LOCATED = { located: true, unread: false };
const NO_PLACE = { located: false, unread: false };

describe("the tags as the reading tool gives them", () => {
  it.each<[string, Record<string, unknown>]>([
    ["the real photo's: latitude empty, longitude 0", { GPSLatitude: "", GPSLongitude: 0, GPSPosition: " 0", GPSLatitudeRef: "North", GPSLongitudeRef: "West" }],
    ["both empty", { GPSLatitude: "", GPSLongitude: "" }],
    ["not numbers", { GPSLatitude: "+40.6892-nan.0000/", GPSLongitude: "nan" }],
    ["NaN and infinity", { GPSLatitude: Number.NaN, GPSLongitude: Number.POSITIVE_INFINITY }],
    ["only the latitude readable", { GPSLatitude: 51.5, GPSLongitude: "" }],
    ["only the longitude readable", { GPSLatitude: "", GPSLongitude: 13.4 }],
    ["only a latitude there", { GPSLatitude: 51.5 }],
    ["only a longitude there", { GPSLongitude: 13.4 }],
    ["a position that cannot be parsed", { GPSPosition: "51.5 " }],
    ["a film's position that cannot be parsed", { GPSCoordinates: ", " }],
    ["latitude out of range", { GPSLatitude: 123, GPSLongitude: 13.4 }],
    ["latitude below the range", { GPSLatitude: -90.1, GPSLongitude: 13.4 }],
    ["longitude out of range", { GPSLatitude: 51.5, GPSLongitude: 200 }],
    ["longitude below the range", { GPSLatitude: 51.5, GPSLongitude: -180.1 }],
  ])("%s: may have a place, and it could not be read", (_name, tags) => {
    const media = mediaFromTags({ Make: "Canon", ...tags });
    expect(said(media)).toEqual(UNREAD);
    expect(media.gps).toBeUndefined();
    expect(media.device).toBe("Canon"); // the other details stay
  });

  it.each<[string, Record<string, unknown>]>([
    ["nothing", {}],
    ["only a version", { GPSVersionID: "2.2.0.0" }],
    ["only a time stamp", { GPSTimeStamp: "10:20:30", GPSDateStamp: "2024:07:14" }],
    ["only an altitude", { GPSAltitude: 120, GPSAltitudeRef: "Above Sea Level" }],
    ["latitude 0 with longitude 0", { GPSLatitude: 0, GPSLongitude: 0 }],
  ])("%s: no place, as before", (_name, tags) => {
    expect(said(mediaFromTags({ Make: "Canon", ...tags }))).toEqual(NO_PLACE);
  });

  it("a readable place stays one, up to the ends of the ranges; a place in words stays one that was found", () => {
    for (const [lat, lon] of [[51.5, -0.12], [90, 180], [-90, -180], [0, 13.4]] as const) {
      const media = mediaFromTags({ GPSLatitude: lat, GPSLongitude: lon });
      expect(media.gps).toEqual({ lat, lon });
      expect(said(media)).toEqual(LOCATED);
    }
    expect(said(mediaFromTags({ GPSLatitude: "", GPSLongitude: "", City: "Gotham" }))).toEqual(LOCATED);
  });
});

it("the mark counts for photos, films and recordings, and for no other kind of file", () => {
  for (const mime of ["image/heic", "video/quicktime", "audio/mp4"]) expect(said({ placeUnread: true }, mime)).toEqual(UNREAD);
  expect(said({ placeUnread: true }, "application/pdf")).toEqual(NO_PLACE);
});

describe("files read by the real tool", () => {
  const ZERO: Dms = [[0, 1], [0, 1], [0, 1]];
  const GOOD_LAT: Dms = [[51, 1], [30, 1], [0, 1]];
  const GOOD_LON: Dms = [[13, 1], [24, 1], [0, 1]];
  // The same two route points as the export's tests use (FR-1136 (1)).
  const POINT = ROUTE_POINT;
  const POINT_ZERO = ROUTE_POINT_ZERO;
  // The same description in other spellings. A drone names its own fields Gps..., not GPS....
  const drone = (lat: string, lon: string): PlaceBlock => ({ xmp: { lat: "", lon: "", written: ` xmlns:drone-dji="http://www.dji.com/drone-dji/1.0/" drone-dji:GpsLatitude="${lat}" drone-dji:GpsLongitude="${lon}"/>` } });
  const numbered = (lat: string, lon: string): PlaceBlock => ({ xmp: { lat: "", lon: "", written: ` xmlns:ns1="http://ns.adobe.com/exif/1.0/"><ns1:GPSLatitude>${lat}</ns1:GPSLatitude><ns1:GPSLongitude>${lon}</ns1:GPSLongitude></rdf:Description>` } });
  const quoted = (lat: string, lon: string): PlaceBlock => ({ xmp: { lat: "", lon: "", written: ` exif:GPSLatitude='${lat}' exif:GPSLongitude='${lon}'/>` } });
  const read = async (name: string, place?: PlaceBlock) => {
    const path = join(tmp, `${name.replace(/\W+/gu, "-")}.tif`);
    await writeFile(path, placePhoto(place));
    return (await extractMetadata(path, "image/tiff")).media!;
  };

  it.each<[string, PlaceBlock]>([
    ["the real photo's block, north west", HALF_PLACE],
    ["the same, north east", { ...HALF_PLACE, lonRef: "E" }],
    ["the same, south east", { ...HALF_PLACE, latRef: "S", lonRef: "E" }],
    // The tool turns an empty value with S or W into 0: this one looks like latitude 0, longitude 0.
    ["the same, south west", { ...HALF_PLACE, latRef: "S" }],
    ["latitude alone half readable", { lat: HALF_LAT, latRef: "N" }],
    ["longitude not readable", { lat: GOOD_LAT, latRef: "N", lon: NOTHING, lonRef: "E" }],
    ["latitude not readable", { lat: NOTHING, latRef: "N", lon: GOOD_LON, lonRef: "E" }],
    ["longitude alone half readable", { lon: HALF_LON, lonRef: "E" }],
    ["half readable, no references", { lat: HALF_LAT, lon: HALF_LON }],
    ["only the degrees missing", { lat: [[0, 0], [25, 1], [0, 1]], latRef: "S", lon: [[0, 0], [40, 1], [0, 1]], lonRef: "W" }],
    ["only one part of all six is a number", { lat: NOTHING, latRef: "S", lon: [[0, 0], [40, 1], [0, 0]], lonRef: "W" }],
    ["on the equator, longitude half readable, west", { lat: ZERO, latRef: "N", lon: HALF_LON, lonRef: "W" }],
    ["on the zero meridian, latitude half readable, south", { lat: HALF_LAT, latRef: "S", lon: ZERO, lonRef: "E" }],
    ["on the equator, longitude nothing, west", { lat: ZERO, latRef: "N", lon: NOTHING, lonRef: "W" }],
    ["a latitude of 0 alone", { lat: ZERO, latRef: "N" }],
    ["not written as fractions, so they cannot be looked at", { lat: "51 25.4903 undef", latRef: "N", lon: "0 40.4137 undef", lonRef: "E" }],
    ["XMP: only the latitude is a number", { xmp: { lat: "51,25.4903N", lon: "" } }],
    ["XMP: out of range", { xmp: { lat: "123,0N", lon: "13,24E" } }],
    // The tool gives an empty value for these too, whatever digits stand beside the word.
    ["XMP: degrees and minutes, the seconds undef", { xmp: { lat: "51 25.4903 undef", lon: "0 40.4137 undef" } }],
    ["XMP: degrees and minutes, the seconds inf", { xmp: { lat: "51,25.4903,inf N", lon: "0,40.4137,inf W" } }],
    ["XMP: only the longitude has digits beside undef", { xmp: { lat: "", lon: "0 40.4137 undef" } }],
    ["XMP in elements: the seconds undef", { xmp: { lat: "51 25.4903 undef", lon: "0 40.4137 undef", elements: true } }],
    ["XMP of a drone: digits beside undef", drone("51 25.4903 undef", "0 40.4137 undef")],
    ["XMP with a digit in its prefix: digits beside undef", numbered("51 25.4903 undef", "")],
    ["XMP in single quotes: digits beside undef", quoted("", "0 40.4137 undef")],
    ["XMP in elements: digits beside undef, in a CDATA section", { xmp: { lat: "<![CDATA[51,25.4903,undef]]>", lon: "", elements: true } }],
    ["XMP of a drone: an empty latitude and a longitude under its misspelt name", { xmp: { lat: "", lon: "", written: ` xmlns:drone-dji="http://www.dji.com/drone-dji/1.0/" drone-dji:GpsLatitude="" drone-dji:GpsLongtitude="13.4"/>` } }],
    ...([
      ["a CDATA section that looks like a tag", "<![CDATA[<N51,25.4903 undef>]]>"],
      ["a CDATA section that looks like a namespace", `<![CDATA[undef xmlns="51.42"]]>`],
      ["a comment", "undef<!-- <N51.42> -->"],
      ["the name of an element inside", "undef<exif:N51.4903/>"],
      ["the digits of another alphabet", "\u0665\u0661,\u0662\u0665N"],
      ["full-width digits", "\uff15\uff11 undef"],
    ] as const).map(([where, lat]): [string, PlaceBlock] => [`XMP in elements: digits in ${where}`, { xmp: { lat, lon: "", elements: true } }]),
    ["XMP in elements: digits in a namespace of the element", { xmp: { lat: "", lon: "", written: `><exif:GPSLatitude xmlns:n="51.4903">undef</exif:GPSLatitude><exif:GPSLongitude/></rdf:Description>` } }],
    ["XMP in elements: the digits in an attribute of the element", { xmp: { lat: "", lon: "", written: `><exif:GPSLatitude exif:was="51,25.4903N"></exif:GPSLatitude><exif:GPSLongitude/></rdf:Description>` } }],
    ["XMP: no number, but its text cannot be looked at", { xmp: { lat: "", lon: "", utf16: true } }],
    ["XMP good, the place block 0/0", { lat: ZERO, latRef: "N", lon: ZERO, lonRef: "E", xmp: { lat: "51,25.4903N", lon: "0,40.4137W" } }],
    // The tool's wrapper takes these tags away and leaves only a warning.
    ["latitude out of range", { lat: [[123, 1], [0, 1], [0, 1]], latRef: "N", lon: GOOD_LON, lonRef: "E" }],
    ["longitude out of range", { lat: GOOD_LAT, latRef: "N", lon: [[200, 1], [0, 1], [0, 1]], lonRef: "E" }],
  ])("%s: may have a place, and it could not be read", async (name, place) => {
    const media = await read(name, place);
    expect(said(media)).toEqual(UNREAD);
    expect(media).toMatchObject({ device: "Canon EOS-1D Mark IV", capturedAt: "2012-06-23T16:19:48" });
  });

  it.each<[string, PlaceBlock | undefined]>([
    ["no place block", undefined],
    ["a version only", {}],
    ["a version, a time stamp and an altitude", { timeAndAltitude: true }],
    ["latitude 0 with longitude 0", { lat: ZERO, latRef: "N", lon: ZERO, lonRef: "E" }],
    // A camera without a position fix: a block of nothing, whatever the references.
    ...(["N", "S", ""] as const).flatMap((latRef) => (["E", "W", ""] as const).map((lonRef): [string, PlaceBlock] => [`all parts 0/0, ${latRef || "-"} ${lonRef || "-"}`, { lat: NOTHING, latRef, lon: NOTHING, lonRef }])),
    ["all parts 0/0, no references", { lat: NOTHING, lon: NOTHING }],
    ["XMP: both empty", { xmp: { lat: "", lon: "" } }],
    ["XMP: no number in either", { xmp: { lat: "nan,nanS", lon: "nan,nanW" } }],
    ["XMP: undef alone", { xmp: { lat: "undef", lon: "undef" } }],
    ["XMP in elements: no number in either", { xmp: { lat: "", lon: "undef", elements: true } }],
    ["XMP of a drone: both empty", drone("", "")],
    ["XMP with a digit in its prefix: both empty", numbered("", "")],
    ["XMP in single quotes: both empty", quoted("", "")],
    ["XMP in elements that close themselves", { xmp: { lat: "", lon: "", written: `><exif:GPSLatitude/><exif:GPSLongitude /></rdf:Description>` } }],
    ["XMP: 0 and 0", { xmp: { lat: "0,0N", lon: "0,0E" } }],
    ["latitude 0 with longitude 0, south west", { lat: ZERO, latRef: "S", lon: ZERO, lonRef: "W" }],
  ])("%s: no place, as before", async (name, place) => {
    expect(said(await read(`none ${name}`, place))).toEqual(NO_PLACE);
  });

  describe.each([["mov", "video/quicktime"], ["m4a", "audio/mp4"]] as const)("%s", (kind, mime) => {
    const GOOD = "+40.6892-074.0445/";
    const BROKEN = "+40.6892-nan.0000/";
    const ZEROS = "+00.0000+000.0000/";
    it.each<[string, Parameters<typeof placeFilm>[1], object]>([
      ["one good position", { keys: GOOD }, LOCATED],
      ["the other good position", { userData: GOOD }, LOCATED],
      ["a broken position", { keys: BROKEN }, UNREAD],
      ["both broken", { keys: BROKEN, userData: BROKEN }, UNREAD],
      ["0/0 first, a good one second", { keys: ZEROS, userData: GOOD }, UNREAD],
      ["0/0 first, a broken one second", { keys: ZEROS, userData: BROKEN }, UNREAD],
      ["the same tag twice, a good position and then 0/0", { userData: [GOOD, ZEROS] }, UNREAD],
      ["on the equator, and then 0/0", { userData: ["+00.0000-074.0445/", ZEROS] }, UNREAD],
      // The tool gives a loci box only through its own Composite values.
      ["only a loci box, a good one", { loci: [40.6892, -74.0445] }, LOCATED],
      ["only a loci box, out of range", { loci: [123, 20] }, UNREAD],
      ["only a loci box, 0/0", { loci: [0, 0] }, NO_PLACE],
      ["out of range", { keys: "+95.0000+000.0000/" }, UNREAD],
      ["0/0", { keys: ZEROS }, NO_PLACE],
      ["both 0/0", { keys: ZEROS, userData: ZEROS }, NO_PLACE],
      ["0/0 with a height", { keys: "+00.0000+000.0000+035.000/" }, NO_PLACE],
      ["no number at all", { keys: "XXXXXXXXXXXXXXXXXX" }, NO_PLACE],
      ["no position", {}, NO_PLACE],
    ])("%s", async (name, place, expected) => {
      const path = join(tmp, `${name.replace(/\W+/gu, "-")}.${kind}`);
      await writeFile(path, placeFilm(kind, place));
      expect(said((await extractMetadata(path, mime)).media!, mime)).toEqual(expected);
    });
  });

  // The points of a track are seen only when the embedded data is read too.
  it.each<[string, Parameters<typeof placeFilm>[1], object]>([
    ["a good point last", { track: [POINT_ZERO, POINT] }, LOCATED],
    ["a good point and then 0/0", { track: [POINT, POINT_ZERO] }, UNREAD],
    ["the same, and the film's own position 0/0", { keys: "+00.0000+000.0000/", track: [POINT, POINT_ZERO] }, UNREAD],
    ["only 0/0", { track: [POINT_ZERO, POINT_ZERO] }, NO_PLACE],
  ])("a film with a track of points, %s", async (name, place, expected) => {
    const path = join(tmp, `track-${name.replace(/\W+/gu, "-")}.mov`);
    await writeFile(path, placeFilm("mov", place));
    expect(said((await extractMetadata(path, "video/quicktime")).media!, "video/quicktime")).toEqual(expected);
  });

  // FR-1225: a recording's embedded data is read as a film's is; the mime alone must not decide.
  it.each<[string, Parameters<typeof placeFilm>[1], object]>([
    ["a good point last", { track: [POINT_ZERO, POINT] }, LOCATED],
    ["a good point and then 0/0", { track: [POINT, POINT_ZERO] }, UNREAD],
    ["the same, and the recording's own position 0/0", { keys: "+00.0000+000.0000/", track: [POINT, POINT_ZERO] }, UNREAD],
    ["only 0/0", { track: [POINT_ZERO, POINT_ZERO] }, NO_PLACE],
  ])("a recording with a track of points, %s", async (name, place, expected) => {
    const path = join(tmp, `sound-track-${name.replace(/\W+/gu, "-")}.m4a`);
    await writeFile(path, placeFilm("m4a", place));
    expect(said((await extractMetadata(path, "audio/mp4")).media!, "audio/mp4")).toEqual(expected);
  });

  it.each([
    ["a film's bytes read as a recording", "mov", "audio/mp4"],
    ["the kind of file written in capitals", "m4a", "AUDIO/MP4"],
    ["the kind of file with a parameter after it", "m4a", "audio/mp4; codecs=mp4a.40.2"],
  ] as const)("a track of two good points, %s: located", async (name, kind, mime) => {
    const path = join(tmp, `sound-${name.replace(/\W+/gu, "-")}.${kind}`);
    await writeFile(path, placeFilm(kind, { track: [POINT, POINT] }));
    const { media } = await extractMetadata(path, mime);
    expect(said(media!, "audio/mp4")).toEqual(LOCATED);
    expect(media!.gps).toEqual({ lat: 51.424838, lon: 13.402057 });
  });

  it.each<[string, Parameters<typeof placeFilm>[1]]>([
    ["without a track", {}],
    ["whose track holds plain words", { track: ["Chapter one", "Chapter two"] }],
  ])("a recording %s: no place, and every detail as the plain reading gives it", async (name, place) => {
    const path = join(tmp, `sound-plain-${name.replace(/\W+/gu, "-")}.m4a`);
    await writeFile(path, placeFilm("m4a", place));
    const { media } = await extractMetadata(path, "audio/mp4");
    expect(said(media!, "audio/mp4")).toEqual(NO_PLACE);
    expect(media).toEqual({ durationSec: 1 });
    expect(media).toEqual((await extractExif(path)).media);
  });

  // FR-1225, after its review: what the first tests did not hold.
  it("a recording of more than a few kB, the good point after a hundred plain lines: located", async () => {
    const bytes = placeFilm("m4a", { track: [...Array.from({ length: 100 }, (_, i) => `Chapter ${i + 1}, a line of plain words and nothing else`), POINT] });
    expect(bytes.length).toBeGreaterThan(4096);
    const path = join(tmp, "sound-long.m4a");
    await writeFile(path, bytes);
    const { media } = await extractMetadata(path, "audio/mp4");
    expect(said(media!, "audio/mp4")).toEqual(LOCATED);
    expect(media!.gps).toEqual({ lat: 51.424838, lon: 13.402057 });
  });

  it.each<[string, () => Promise<unknown>]>([
    ["fails", () => Promise.reject(new Error("timeout"))],
    ["gives an error of the tool", () => Promise.resolve({ Error: "File format error", errors: ["File format error"] })],
  ])("the reading of a recording %s: not read, so it may have a place, and it is not read a second time", async (_name, first) => {
    const path = join(tmp, "sound-read-fails.m4a");
    await writeFile(path, placeFilm("m4a", { track: [POINT, POINT] }));
    let asked = 0;
    setExifReaderForTests(() => (asked++ === 0 ? first() : Promise.resolve({ Duration: 1, errors: [] })));
    try {
      const { media } = await extractMetadata(path, "audio/mp4");
      expect(media).toEqual({ readFailed: true });
      expect(said(media!, "audio/mp4")).toEqual(UNREAD);
      expect(asked).toBe(1);
    } finally {
      setExifReaderForTests(undefined);
    }
  });

  it("the embedded data is asked for a recording and a film, and not for a photo", async () => {
    const files = [
      ["asked.m4a", placeFilm("m4a", {}), "audio/mp4", true],
      ["asked.mov", placeFilm("mov", {}), "video/quicktime", true],
      ["asked.jpg", asJpeg(placePhoto()), "image/jpeg", false],
    ] as const;
    for (const [name, bytes, mime, embedded] of files) {
      const path = join(tmp, name);
      await writeFile(path, bytes);
      const spy = vi.spyOn(ExifTool.prototype, "read");
      try {
        await extractMetadata(path, mime);
        expect(spy.mock.calls.length).toBeGreaterThan(0);
        expect([name, spy.mock.calls.some((args) => JSON.stringify(args).includes('"-ee"'))]).toEqual([name, embedded]);
      } finally {
        spy.mockRestore();
      }
    }
  });

  // The way of bulk import, watched folders and device import to the same reading.
  it("the plan for an item's files: a recording with a route is located, one whose route ends without a fix is unread, and neither gets a viewing copy", async () => {
    const route = join(tmp, "plan-route.m4a");
    const noFix = join(tmp, "plan-no-fix.m4a");
    const plain = join(tmp, "plan-plain.m4a");
    await writeFile(route, placeFilm("m4a", { track: [POINT, POINT] }));
    await writeFile(noFix, placeFilm("m4a", { track: [POINT, POINT_ZERO] }));
    await writeFile(plain, placeFilm("m4a", { track: ["Chapter one", "Chapter two"] }));
    expect(await planProxies([{ path: route, mime: "audio/mp4" }])).toEqual({ located: true, proxies: [] });
    expect(await planProxies([{ path: noFix, mime: "audio/mp4" }], { all: true })).toEqual({ located: true, unread: true, proxies: [] });
    expect(await planProxies([{ path: plain, mime: "audio/mp4" }, { path: route, mime: "audio/mp4" }])).toEqual({ located: true, proxies: [] });
    expect(await planProxies([{ path: plain, mime: "audio/mp4" }])).toEqual({ located: false, proxies: [] });
  });

  // A known effect of reading sound as film is read: the whole file is looked at, also what follows the sound.
  it.each([["before", true], ["after", false]] as const)("a recording (.wav) that names a country in a chunk %s the sound: located by the name", async (where, first) => {
    const chunk = (id: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.write(id, 0, "latin1");
      head.writeUInt32LE(body.length, 4);
      return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
    };
    const format = Buffer.alloc(16);
    [1, 1].forEach((n, i) => format.writeUInt16LE(n, i * 2)); // PCM, one channel
    [8000, 16000].forEach((n, i) => format.writeUInt32LE(n, 4 + i * 4));
    [2, 16].forEach((n, i) => format.writeUInt16LE(n, 12 + i * 2));
    const sound = chunk("data", Buffer.alloc(16000));
    const names = chunk("LIST", Buffer.concat([Buffer.from("INFO", "latin1"), chunk("ICNT", Buffer.from("Germany\0", "latin1"))]));
    const body = Buffer.concat([Buffer.from("WAVE", "latin1"), chunk("fmt ", format), ...(first ? [names, sound] : [sound, names])]);
    const path = join(tmp, `country-${where}.wav`);
    await writeFile(path, chunk("RIFF", body));
    const { media } = await extractMetadata(path, "audio/wav");
    expect(said(media!, "audio/wav")).toEqual(LOCATED);
    expect(media!.locationText).toBe(true);
    expect(media!.gps).toBeUndefined();
  });

  it.each<[string, Record<string, unknown>]>([
    ["the tags were taken away", { warnings: ["Ignoring zero coordinates from GPSLatitude/GPSLongitude"] }],
    ["the values are empty", { GPSLatitude: "", GPSLongitude: "", warnings: [] }],
  ])("%s and the second look at the file fails: the place counts as unread, the other details stay", async (_name, tags) => {
    setExifReaderForTests(async () => ({ Make: "Canon", errors: [], ...tags }));
    try {
      const { media } = await extractMetadata(join(tmp, "gone.tif"), "image/tiff");
      expect(said(media!)).toEqual(UNREAD);
      expect(media!.device).toBe("Canon");
    } finally {
      setExifReaderForTests(undefined);
    }
  });

  it("the text of the XMP cannot be read again: the place counts as unread", async () => {
    const readRaw = ExifTool.prototype.readRaw;
    const spy = vi.spyOn(ExifTool.prototype, "readRaw").mockImplementation(function (this: ExifTool, ...args) {
      return JSON.stringify(args).includes('"-XMP"') ? Promise.reject(new Error("gone")) : readRaw.apply(this, args);
    });
    try {
      expect(said(await read("xmp empty, not read again", { xmp: { lat: "", lon: "" } }))).toEqual(UNREAD);
      expect(spy.mock.calls.filter((args) => JSON.stringify(args).includes('"-XMP"'))).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  // FR-1136 (2): of a damaged place block only a warning is left, and the tool gives only the first warning of a file.
  describe("a damaged place block", () => {
    const GOOD: PlaceBlock = { lat: GOOD_LAT, latRef: "N", lon: GOOD_LON, lonRef: "E" };
    const readBytes = async (name: string, bytes: Buffer, jpeg = false) => {
      const path = join(tmp, `${name.replace(/\W+/gu, "-")}.${jpeg ? "jpg" : "tif"}`);
      await writeFile(path, jpeg ? asJpeg(bytes) : bytes);
      return (await extractMetadata(path, jpeg ? "image/jpeg" : "image/tiff")).media!;
    };
    const kinds = Object.keys(DAMAGES) as Array<keyof typeof DAMAGES>;

    it.each(kinds.flatMap((k) => [[k, false], [k, true]] as const))("%s (as a JPEG: %s): may have a place, and it could not be read", async (damage, jpeg) => {
      const media = await readBytes(`damaged ${damage}`, damagedPhoto(placePhoto(GOOD), damage), jpeg);
      expect(said(media)).toEqual(UNREAD);
      expect(media.gps).toBeUndefined();
      expect(media.device).toBe("Canon EOS-1D Mark IV"); // the other details stay
    });

    it("another warning stands before it", async () => {
      expect(said(await readBytes("two warnings", photoWithOtherFault(damagedPhoto(placePhoto(GOOD), "the count of its entries"))))).toEqual(UNREAD);
    });

    it("a place block of nothing beside a damaged coordinate", async () => {
      const half = Buffer.from(placePhoto({ ...GOOD, lat: NOTHING }));
      expect(said(await readBytes("nothing and damaged", damagedPhoto(half, "where both coordinates stand, inside the block")))).toEqual(UNREAD);
    });

    it("a warning about something else: no place stays none, a good place stays one", async () => {
      for (const [i, block] of [undefined, {}, { timeAndAltitude: true }].entries()) {
        const bytes = photoWithOtherFault(placePhoto(block));
        expect(said(await readBytes(`other fault ${i}`, bytes))).toEqual(NO_PLACE);
        expect(said(await readBytes(`other fault ${i}`, bytes, true))).toEqual(NO_PLACE);
      }
      const media = await readBytes("other fault, good place", photoWithOtherFault(placePhoto(GOOD)));
      expect(said(media)).toEqual(LOCATED);
      expect(media.gps).toEqual({ lat: 51.5, lon: 13.4 });
    });

    it("a place that was read well is not marked, whatever else of the block is damaged", async () => {
      const bytes = placePhoto({ ...GOOD, timeAndAltitude: true });
      const at = bytes.indexOf(Buffer.from([7, 0, 5, 0])); // the entry of the time stamp
      bytes.writeUInt16LE(99, at + 2);
      const media = await readBytes("damaged time stamp", bytes);
      expect(media.gps).toEqual({ lat: 51.5, lon: 13.4, alt: 120 });
      expect(media.placeUnread).toBeUndefined();
    });

    it.each<[string, string[], object]>([
      ["a minor warning about large lists", ["[Minor] Not decoding some large array(s). Ignore minor errors to decode"], NO_PLACE],
      ["a minor warning about timed positions", ["[minor] Use the ExtractEmbedded option to decode timed GPS"], NO_PLACE],
      ["the block named a second time", ["GPS pointer references previous GPS directory"], NO_PLACE],
      ["a block of a size that cannot be", ["Illegal GPS directory size (20 entries)"], UNREAD],
      ["a value that cannot be reached", ["Invalid offset for GPS entry 2"], UNREAD],
      ["a damaged block that the tool calls a minor matter", ["[minor] Bad GPS directory"], UNREAD],
    ])("%s", async (_name, warnings, expected) => {
      setExifReaderForTests(async () => ({ Make: "Canon", errors: [], warnings }));
      try {
        expect(said((await extractMetadata(join(tmp, "gone.tif"), "image/tiff")).media!)).toEqual(expected);
      } finally {
        setExifReaderForTests(undefined);
      }
    });

    it("the warnings are read again without the points of a film's track: on a long film that takes minutes", async () => {
      const spy = vi.spyOn(ExifTool.prototype, "readRaw");
      try {
        expect(said(await readBytes("other fault, how it is read", photoWithOtherFault(placePhoto())))).toEqual(NO_PLACE);
        const asked = spy.mock.calls.map((args) => JSON.stringify(args)).filter((args) => args.includes('"-Warning"'));
        expect(asked).toHaveLength(1);
        expect(asked[0]).not.toContain('"-ee"');
      } finally {
        spy.mockRestore();
      }
    });

    it("the warnings of the file cannot be read again: the place counts as unread", async () => {
      setExifReaderForTests(async () => ({ Make: "Canon", errors: [], Warning: "Bad IFD1 directory", warnings: ["Bad IFD1 directory"] }));
      try {
        expect(said((await extractMetadata(join(tmp, "gone.tif"), "image/tiff")).media!)).toEqual(UNREAD);
      } finally {
        setExifReaderForTests(undefined);
      }
    });
  });

  // FR-1136 (3): the place a photo shows is a place too, though never the one where it was taken.
  describe("a file with only a destination", () => {
    const dest = (latRef: "N" | "S", lonRef: "E" | "W", lat = GOOD_LAT, lon = GOOD_LON): PlaceBlock => ({ dest: { lat, latRef, lon, lonRef } });
    const xmp = (lat: string, lon: string): PlaceBlock => ({ xmp: { lat: "", lon: "", written: ` exif:GPSDestLatitude="${lat}" exif:GPSDestLongitude="${lon}"/>` } });

    it.each<[string, PlaceBlock, object]>([
      ["a good one", dest("N", "E"), LOCATED],
      ["south west", dest("S", "W"), LOCATED],
      ["on the equator", dest("N", "E", ZERO), LOCATED],
      ["only its latitude", { dest: { lat: GOOD_LAT, latRef: "N" } }, LOCATED],
      ["beside a place of nothing", { ...dest("N", "E"), lat: NOTHING, latRef: "N", lon: NOTHING, lonRef: "W" }, LOCATED],
      ["in XMP", xmp("51,25.4903N", "0,40.4137W"), LOCATED],
      ["half readable", dest("N", "W", HALF_LAT, HALF_LON), UNREAD],
      ["half readable, south", dest("S", "W", HALF_LAT, HALF_LON), UNREAD],
      ["in XMP, digits beside undef", xmp("51 25.4903 undef", ""), UNREAD],
      ["all parts 0/0", dest("N", "E", NOTHING, NOTHING), NO_PLACE],
      ["all parts 0/0, south west", dest("S", "W", NOTHING, NOTHING), NO_PLACE],
      ["0 and 0", dest("N", "E", ZERO, ZERO), NO_PLACE],
      ["in XMP, both empty", xmp("", ""), NO_PLACE],
    ])("%s", async (name, place, expected) => {
      const media = await read(`dest ${name}`, place);
      expect(said(media)).toEqual(expected);
      expect(media.gps).toBeUndefined();
    });

    // Of a file whose own place is 0/0 the tool's wrapper takes every GPS tag away, the destination too.
    describe.each<[string, PlaceBlock]>([
      ["nothing, south west", { lat: NOTHING, latRef: "S", lon: NOTHING, lonRef: "W" }],
      ["0 and 0", { lat: ZERO, latRef: "N", lon: ZERO, lonRef: "E" }],
      ["0 and 0, no references", { lat: ZERO, lon: ZERO }],
    ])("beside an own place of %s", (own, block) => {
      it.each<[string, PlaceBlock, object]>([
        ["a good one", dest("N", "E"), LOCATED],
        ["on the equator", dest("N", "E", ZERO), LOCATED],
        ["half readable", dest("N", "E", HALF_LAT, HALF_LON), UNREAD],
        ["half readable, south west", dest("S", "W", HALF_LAT, HALF_LON), UNREAD],
        ["all parts 0/0, south west", dest("S", "W", NOTHING, NOTHING), NO_PLACE],
        ["0 and 0", dest("N", "E", ZERO, ZERO), NO_PLACE],
      ])("%s", async (name, place, expected) => {
        const path = join(tmp, `dest-dropped-${`${own} ${name}`.replace(/\W+/gu, "-")}`);
        const photo = placePhoto({ ...block, ...place });
        await writeFile(`${path}.tif`, photo);
        await writeFile(`${path}.jpg`, asJpeg(photo));
        for (const [file, mime] of [[`${path}.tif`, "image/tiff"], [`${path}.jpg`, "image/jpeg"]] as const) {
          const media = (await extractMetadata(file, mime)).media!;
          expect(said(media)).toEqual(expected);
          expect(media.gps).toBeUndefined();
        }
      });
    });

    it.each<[string, string, string, object]>([
      ["a good one", "51,25.4903N", "0,40.4137W", LOCATED],
      ["digits beside undef", "51 25.4903 undef", "", UNREAD],
      ["both empty", "", "", NO_PLACE],
    ])("in XMP, beside an own place of 0 and 0: %s", async (name, lat, lon, expected) => {
      const written = ` exif:GPSLatitude="0,0N" exif:GPSLongitude="0,0E" exif:GPSDestLatitude="${lat}" exif:GPSDestLongitude="${lon}"/>`;
      expect(said(await read(`dest dropped xmp ${name}`, { xmp: { lat: "", lon: "", written } }))).toEqual(expected);
    });

    it("beside a good place nothing changes", async () => {
      const own = { lat: GOOD_LAT, latRef: "N", lon: GOOD_LON, lonRef: "E" } as const;
      expect(await read("own and dest", { ...own, ...dest("S", "W", HALF_LAT) })).toEqual(await read("own alone", own));
    });
  });

  // FR-1136: the tool gives 0 for an empty value with S or W.
  describe("one coordinate is 0", () => {
    it.each<[string, PlaceBlock]>([
      ["longitude nothing, west", { lat: GOOD_LAT, latRef: "N", lon: NOTHING, lonRef: "W" }],
      ["longitude half readable, west", { lat: GOOD_LAT, latRef: "S", lon: HALF_LON, lonRef: "W" }],
      ["latitude nothing, south", { lat: NOTHING, latRef: "S", lon: GOOD_LON, lonRef: "E" }],
      ["latitude half readable, south", { lat: HALF_LAT, latRef: "S", lon: GOOD_LON, lonRef: "W" }],
    ])("%s: no place is made up, it could not be read", async (name, place) => {
      const media = await read(`made up ${name}`, place);
      expect(media.gps).toBeUndefined();
      expect(said(media)).toEqual(UNREAD);
    });

    it.each<[string, PlaceBlock, { lat: number; lon: number }]>([
      ["latitude, south", { lat: ZERO, latRef: "S", lon: GOOD_LON, lonRef: "E" }, { lat: 0, lon: 13.4 }],
      ["latitude, north", { lat: ZERO, latRef: "N", lon: GOOD_LON, lonRef: "W" }, { lat: 0, lon: -13.4 }],
      ["longitude, west", { lat: GOOD_LAT, latRef: "S", lon: ZERO, lonRef: "W" }, { lat: -51.5, lon: 0 }],
      ["longitude, east", { lat: GOOD_LAT, latRef: "N", lon: ZERO, lonRef: "E" }, { lat: 51.5, lon: 0 }],
      ["a hand's breadth south of the equator", { lat: [[0, 1], [0, 1], [1, 1000]], latRef: "S", lon: GOOD_LON, lonRef: "E" }, { lat: 0, lon: 13.4 }],
      ["in XMP", { xmp: { lat: "51,30N", lon: "0,0W" } }, { lat: 51.5, lon: 0 }],
    ])("a true 0 stays a place: %s", async (name, place, gps) => {
      const media = await read(`true 0 ${name}`, place);
      expect(media.gps!.lat).toBeCloseTo(gps.lat, 5);
      expect(media.gps!.lon).toBeCloseTo(gps.lon, 5);
      expect(said(media)).toEqual(LOCATED);
    });

    it.each<[string, Parameters<typeof placeFilm>[1]]>([
      ["in its position", { keys: "+00.0000-074.0445/" }],
      ["in a loci box, which the tool gives only through its own values", { loci: [0, -74.0445] }],
      ["in its position, beside a track of points", { keys: "+00.0000-074.0445/", track: [POINT, POINT] }],
      ["in the other position, beside a track of points", { userData: "+00.0000-074.0445/", track: [POINT, POINT] }],
    ])("a film on the equator, %s, stays located", async (name, place) => {
      const path = join(tmp, `equator-${name.replace(/\W+/gu, "-")}.mov`);
      await writeFile(path, placeFilm("mov", place));
      const { media } = await extractMetadata(path, "video/quicktime");
      expect(Math.abs(media!.gps!.lat)).toBe(0);
      expect(media!.gps!.lon).toBeCloseTo(-74.0445, 3);
      expect(said(media!, "video/quicktime")).toEqual(LOCATED);
    });

    it("the file cannot be looked at again: the 0 is not taken for a place", async () => {
      setExifReaderForTests(async () => ({ Make: "Canon", errors: [], GPSLatitude: 51.5, GPSLongitude: 0 }));
      try {
        const media = (await extractMetadata(join(tmp, "gone.tif"), "image/tiff")).media!;
        expect(media.gps).toBeUndefined();
        expect(said(media)).toEqual(UNREAD);
        expect(media.device).toBe("Canon");
      } finally {
        setExifReaderForTests(undefined);
      }
    });
  });

  it("a readable place stays one", async () => {
    const media = await read("good", { lat: GOOD_LAT, latRef: "N", lon: GOOD_LON, lonRef: "E" });
    expect(media.gps).toEqual({ lat: 51.5, lon: 13.4 });
    expect(said(media)).toEqual(LOCATED);
  });
});
