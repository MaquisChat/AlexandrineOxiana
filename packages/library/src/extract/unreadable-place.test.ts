/** FR-1106: a file that names a place the app cannot read counts as a file whose place could not be read, never as one without a place. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { locationUnread, mayHaveLocation } from "../import/resolve.js";
import { extractMetadata, mediaFromTags, shutdownExtractors } from "./index.js";
import { HALF_LAT, HALF_LON, HALF_PLACE, placePhoto, type Dms, type PlaceBlock } from "./place-testing.js";

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ao-place-"));
});
afterAll(async () => {
  await shutdownExtractors();
  await rm(tmp, { recursive: true, force: true });
});

const said = (media: ReturnType<typeof mediaFromTags>) => ({ located: mayHaveLocation("image/jpeg", { media }), unread: locationUnread("image/jpeg", { media }) });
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

describe("files read by the real tool", () => {
  const NOTHING: Dms = [[0, 0], [0, 0], [0, 0]];
  const ZERO: Dms = [[0, 1], [0, 1], [0, 1]];
  const GOOD_LAT: Dms = [[51, 1], [30, 1], [0, 1]];
  const GOOD_LON: Dms = [[13, 1], [24, 1], [0, 1]];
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
    ["latitude 0 with longitude 0, south west", { lat: ZERO, latRef: "S", lon: ZERO, lonRef: "W" }],
  ])("%s: no place, as before", async (name, place) => {
    expect(said(await read(`none ${name}`, place))).toEqual(NO_PLACE);
  });

  it("a readable place stays one", async () => {
    const media = await read("good", { lat: GOOD_LAT, latRef: "N", lon: GOOD_LON, lonRef: "E" });
    expect(media.gps).toEqual({ lat: 51.5, lon: 13.4 });
    expect(said(media)).toEqual(LOCATED);
  });
});
