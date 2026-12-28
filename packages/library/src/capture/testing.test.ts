/**
 * The stand-in media worker (testing.ts) against the real worker's own rules (R674 B): the same error
 * names, the same arguments per quality, the same refusals and the same platform reasons as
 * services/media-worker/ao_worker/download.py, so that the tests built on it prove what the app does.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_TOOLS_DIR, STUB_TOKEN, captionArgs, downloadKept, gallerydlArgs, platformReason, startToolWorker, ytdlpArgs, type ToolWorker } from "./testing.js";

// The worker's error cases (test_download.py's test_map_error and the rest, R674 B) are in the shared
// file services/media-worker/tests/fixtures/download-error-cases.json, run against the stand-in by
// download-error-cases.test.ts (FR-773, R705).
describe("the stand-in worker mirrors the real one (R674 B)", () => {
  it("the same arguments per quality as the worker", () => {
    const after = (args: string[], flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
    const fmt = (params: Record<string, unknown>, ffmpeg = true) => {
      const a = ytdlpArgs("https://x.test/p", "/out", params, ffmpeg);
      return [after(a, "-f"), after(a, "-S"), a.includes("-x"), after(a, "--merge-output-format"), a.includes("--abort-on-unavailable-fragments")];
    };
    expect(fmt({ quality: "best" })).toEqual(["bv*+ba/b", "res,fps,vcodec:h264,acodec:m4a", false, "mp4", true]);
    expect(fmt({ quality: "1080p" })).toEqual(["bv*+ba/b", "res:1080,fps,vcodec:h264,acodec:m4a", false, "mp4", true]);
    expect(fmt({ quality: "720p" })).toEqual(["bv*+ba/b", "res:720,fps,vcodec:h264,acodec:m4a", false, "mp4", true]);
    expect(fmt({ quality: "audio" })).toEqual(["ba[ext=m4a]/ba/b", undefined, true, undefined, true]);
    expect(fmt({ quality: "ready" })).toEqual(["b", undefined, false, undefined, true]);
    // nothing asked and ffmpeg found: the 720p default; ffmpeg not found: no format at all
    expect(fmt({})).toEqual(["bv*+ba/b", "res:720,fps,vcodec:h264,acodec:m4a", false, "mp4", true]);
    expect(fmt({}, false)).toEqual(["b", undefined, false, undefined, true]);
    expect(fmt({ quality: "ready" }, false)).toEqual(["b", undefined, false, undefined, true]);
    // an enumeration asks for no format and never aborts on fragments
    expect(fmt({ flatList: true })).toEqual([undefined, undefined, false, undefined, false]);
    expect(fmt({ metadataOnly: true, quality: "720p" })).toEqual([undefined, undefined, false, undefined, false]);
    // TikTok: a finished file first, for its own sound (FR-1027; test_a_tiktok_video_is_asked_for_with_its_own_sound)
    for (const [quality, f] of Object.entries({ best: "b/bv*+ba", "1080p": "b/bv*+ba", "720p": "b/bv*+ba", audio: "b/ba", ready: "b" })) {
      const args = ytdlpArgs("https://vm.tiktok.com/ZMabc/", "/out", { quality }, true);
      expect([quality, after(args, "-f"), args.includes("-x")]).toEqual([quality, f, quality === "audio"]);
      expect(after(args, "--playlist-items")).toBe("0"); // test_nothing_of_a_tiktok_list_is_downloaded_but_its_details
    }
    const a = ytdlpArgs("https://x.test/p", "/out", { quality: "720p" }, true);
    expect(a.indexOf("-f")).toBeLessThan(a.indexOf("--"));
    expect(a.at(-1)).toBe("https://x.test/p");
    expect(after(a, "--sleep-requests")).toBe("2");
    expect(after(ytdlpArgs("https://x.test/p", "/out", { cookiesFromBrowser: "firefox" }, true), "--cookies-from-browser")).toBe("firefox");
    // the picture tool is told the site whose sign-in it may read
    expect(after(gallerydlArgs("https://www.instagram.com/p/x/", "/out", { cookiesFromBrowser: "chrome" }), "--cookies-from-browser")).toBe("chrome/.instagram.com");
    // gallery-dl: inclusive dates, as the worker filters them, and a number, both of whole posts, not of their pictures
    // (FR-1035), the number after the dates; the list is read no further than the first post that is too old and not pinned
    const limits = (p: Record<string, unknown>, url = "https://www.instagram.com/x/") => gallerydlArgs(url, "/out", p).flatMap((a, i, all) => (/^--(post-)?(range|filter)$/.test(a) ? [`${a} ${all[i + 1]}`] : []));
    const from = "(date >= datetime(2026, 1, 1) or (not pinned and abort()))";
    expect(limits({ dateAfter: "20260101", dateBefore: "20261231", maxItems: 3 })).toEqual([`--post-filter ${from} and date < datetime(2027, 1, 1)`, "--post-range 1-3"]);
    expect(limits({ dateAfter: "20260101" })).toEqual([`--post-filter ${from}`]);
    expect(limits({ maxItems: 3 })).toEqual(["--post-range 1-3"]);
    // the date the tool gives a highlight is the time it was last watched
    expect(limits({ dateAfter: "20260101", maxItems: 3 }, "https://www.instagram.com/x/highlights/")).toEqual([]);
    expect(limits({ maxItems: 3 }, "https://www.instagram.com/x/highlights/")).toEqual(["--post-range 1-3"]);
    const g = gallerydlArgs("https://www.instagram.com/x/", "/out", {});
    // The worker's list byte for byte (test_download.py, test_the_picture_tools_whole_list): the folder the tool is
    // started in, and no other (FR-1184).
    expect(g).toEqual(["--config-ignore", "--write-metadata", "-D", ".", "--sleep", "3-8", "-o", "user-cache=memory", "-o", "cache.file=:memory:", "--", "https://www.instagram.com/x/"]);
    // a wait before every file that is downloaded, none for a list (FR-1035); the tool's own pause between requests is not touched
    expect(after(g, "--sleep")).toBe("3-8");
    const list = gallerydlArgs("https://www.instagram.com/x/", "/out", { flatList: true, metadataOnly: true });
    expect(list).toEqual(expect.arrayContaining(["--no-download", "--verbose"]));
    // only a list says more than its error lines (FR-1029)
    expect(g).not.toContain("--verbose");
    expect(list).not.toContain("--sleep");
    expect(list.filter((a) => a.includes("sleep-request"))).toEqual([]);
    // the tool keeps nothing it learned about a person, and no file of its own (FR-1033)
    expect(g.flatMap((a, i) => (g[i - 1] === "-o" ? [a] : []))).toEqual(expect.arrayContaining(["user-cache=memory", "cache.file=:memory:"]));
  });

  it("a download only lists the captions, for a run of their own; none in a listing or for the details alone (FR-1025)", () => {
    // Without ffmpeg and a quality: the worker's list byte for byte (test_download.py, `before`).
    expect(ytdlpArgs("https://x.test/p", "/out", {}, false)).toEqual([
      "--ignore-config", "--newline", "--no-color", "-o", "%(id)s.%(ext)s",
      "--write-info-json", "--write-thumbnail", "--no-overwrites",
      "--sleep-requests", "2", "--sleep-interval", "3", "--max-sleep-interval", "8",
      "--retries", "3", "--no-playlist", "-f", "b", "--write-subs", "--sub-langs", "-all", "--abort-on-error", "--match-filters", "!is_live",
      "--abort-on-unavailable-fragments", "--", "https://x.test/p",
    ]);
    // The run for the captions, by the details file: the worker's list byte for byte
    // (test_download.py, test_the_captions_come_by_the_details_file_in_a_run_of_their_own). It names no folder to write to (FR-1184).
    expect(captionArgs("https://x.test/p", ["de", "en", "en-orig"], "/out/abc123.info.json", { cookiesFromBrowser: "firefox" })).toEqual([
      "--ignore-config", "--newline", "--no-color", "-o", "%(id)s.%(ext)s",
      "--ignore-errors", "--no-overwrites", "--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", "de,en,en-orig",
      "--sleep-subtitles", "2", "--retries", "3", "--cookies-from-browser", "firefox", "--load-info-json", "/out/abc123.info.json",
    ]);
    // Instagram's posts have parts: one that fails does not end the run.
    expect(ytdlpArgs("https://www.instagram.com/reel/post9/", "/out", {}, false)).not.toContain("--abort-on-error");
    for (const p of [{ flatList: true }, { metadataOnly: true }]) {
      const args = ytdlpArgs("https://x.test/p", "/out", p, true);
      expect(args.filter((a) => a.includes("sub") || a === "--abort-on-error" || a === "!is_live")).toEqual([]);
      expect(args.filter((a) => a.endsWith("-playlist"))).toEqual([p.flatList ? "--flat-playlist" : "--no-playlist"]); // FR-1026
    }
  });

  it("with comments, the site's own count is set aside with the worker's own option, word for word; without them it is not (FR-840)", () => {
    const a = ytdlpArgs("https://x.test/p", "/out", { includeComments: true, metadataOnly: true }, true);
    const at = a.indexOf("--write-comments");
    expect(a.slice(at + 1, at + 3)).toEqual(["--parse-metadata", String.raw`%(comment_count)s:^(?P<ao_reported_comment_count>\d+)$`]);
    expect(at + 2).toBeLessThan(a.indexOf("--"));
    expect(ytdlpArgs("https://x.test/p", "/out", { metadataOnly: true }, true)).not.toContain("--parse-metadata");
  });

  it("a failure in the middle of a download is a failure unless a finished media file was written", () => {
    const media = ["/o/a.info.json", "/o/a.mp4"];
    const unjoined = ["/o/a.info.json", "/o/a.f137.mp4", "/o/a.webp"];
    for (const code of ["NETWORK_LOST", "DISK_FULL", "TOOL_NOT_INSTALLED"]) expect([code, downloadKept("yt-dlp", {}, code, media, [])]).toEqual([code, false]);
    expect(downloadKept("yt-dlp", {}, "RATE_LIMITED", media, [])).toBe(true);
    expect(downloadKept("yt-dlp", {}, "RATE_LIMITED", unjoined, [])).toBe(false);
    expect(downloadKept("yt-dlp", {}, "EXTRACTOR_ERROR", ["/o/a.webp", "/o/a.en.vtt"], [])).toBe(false);
    // the worker's test_a_failed_join_leaves_no_finished_recording and _is_finished_media cases
    for (const leftover of ["abc.temp.mp4", "abc.fhls-720p.mp4", "abc.f251-drc.webm", "abc.mp4.part", "abc.mp4.ytdl"]) {
      expect([leftover, downloadKept("yt-dlp", {}, "EXTRACTOR_ERROR", ["/o/abc123.info.json", "/o/abc123.webp", `/o/${leftover}`], [])]).toEqual([leftover, false]);
    }
    expect(downloadKept("yt-dlp", {}, "RATE_LIMITED", ["/o/abc123.info.json", "/o/abc.mp4"], [])).toBe(true);
    expect(downloadKept("yt-dlp", {}, "RATE_LIMITED", ["/o/my-video.mp4"], [])).toBe(true);
    expect(downloadKept("yt-dlp", {}, "RATE_LIMITED", ["/o/abc.m4a"], [])).toBe(true);
    // an enumeration keeps what it listed, a yt-dlp list only with a post in it (FR-1006); gallery-dl keeps any file
    expect(downloadKept("yt-dlp", { flatList: true }, "RATE_LIMITED", [], ["/o/p.info.json"], 1)).toBe(true);
    expect(downloadKept("yt-dlp", { flatList: true }, "RATE_LIMITED", [], ["/o/p.info.json"], 0)).toBe(false);
    // details asked for and none written: nothing of what was asked, whatever else came (FR-1028)
    for (const tool of ["yt-dlp", "gallery-dl"]) {
      expect([tool, downloadKept(tool, { metadataOnly: true }, "EXTRACTOR_ERROR", ["/o/a.webp"], [])]).toEqual([tool, false]);
      expect([tool, downloadKept(tool, { metadataOnly: true }, "EXTRACTOR_ERROR", ["/o/a.webp"], ["/o/a.info.json"])]).toEqual([tool, true]);
    }
    expect(downloadKept("yt-dlp", { flatList: true }, "DISK_FULL", [], ["/o/p.info.json"], 1)).toBe(false);
    // after a slow-down or a lost connection the whole picture post is asked for again (FR-1029)
    expect(downloadKept("gallery-dl", {}, "EXTRACTOR_ERROR", ["/o/1.jpg"], [])).toBe(true);
    for (const code of ["NETWORK_LOST", "RATE_LIMITED"]) expect([code, downloadKept("gallery-dl", {}, code, ["/o/1.jpg"], [])]).toEqual([code, false]);
    expect(downloadKept("gallery-dl", { metadataOnly: true }, "RATE_LIMITED", [], ["/o/1.jpg.json"])).toBe(true);
  });

  it("the platform's reason is taken from the last error line, lines split at a lone \\r as the worker splits them (R705)", () => {
    // The worker (splitlines) answers "This video is private" for both texts.
    expect(platformReason("ERROR: [youtube] x: Video unavailable\rERROR: [youtube] y: This video is private", "PRIVATE")).toBe("This video is private");
    expect(platformReason("ERROR: [youtube] x: Video unavailable\r\nERROR: [youtube] y: This video is private", "PRIVATE")).toBe("This video is private");
  });

  it("the platform's reason by the worker's visible rule", () => {
    expect(platformReason("ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader", "NOT_FOUND_OR_REMOVED")).toBe(
      "Video unavailable. This video has been removed by the uploader",
    );
    // cut where the downloader speaks for itself
    expect(platformReason("ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.", "LOGIN_REQUIRED")).toBe(
      "Sign in to confirm you're not a bot.",
    );
    expect(platformReason("ERROR: [youtube] abc: Private video; please report this issue on https://x", "PRIVATE")).toBe("Private video");
    // the worker's sign-in cases: "use" in either case goes with the advice; a bare option is cut too
    const signIn = "ERROR: [youtube] abc: Sign in to confirm you’re not a bot. %s --cookies-from-browser or --cookies";
    expect(platformReason(signIn.replace("%s", "Use"), "LOGIN_REQUIRED")).toBe("Sign in to confirm you’re not a bot.");
    expect(platformReason(signIn.replace("%s", "use"), "LOGIN_REQUIRED")).toBe("Sign in to confirm you’re not a bot.");
    expect(platformReason("ERROR: [youtube] abc: This video is private --ask the owner", "PRIVATE")).toBe("This video is private");
    expect(platformReason("ERROR: [youtube] abc: Removed. Please see --help", "NOT_FOUND_OR_REMOVED")).toBe("Removed.");
    // a refusal that has no code of its own shows its words, a guess of the tool's does not (FR-1029)
    expect(platformReason("ERROR: [youtube] abc: Premieres in 3 hours", "EXTRACTOR_ERROR")).toBe("Premieres in 3 hours");
    expect(platformReason("ERROR: [TikTok] 7: Your IP address is blocked from accessing this post", "EXTRACTOR_ERROR")).toBeUndefined();
    expect(platformReason("ERROR: [youtube] abc: The uploader has not made this video available (caused by X)", "GEO_BLOCKED")).toBe("The uploader has not made this video available");
    // the last such line counts
    expect(platformReason("ERROR: [youtube] abc: first\nERROR: [youtube] abc: second", "NOT_FOUND_OR_REMOVED")).toBe("second");
    // only for the four codes about the video itself
    expect(platformReason("ERROR: [youtube] abc: HTTP Error 429: Too Many Requests", "RATE_LIMITED")).toBeUndefined();
    expect(platformReason("ERROR: [youtube] abc: Unable to download webpage: <urlopen error timed out>", "NETWORK_LOST")).toBeUndefined();
    expect(platformReason("ERROR: unable to write data: [Errno 28] No space left on device", "DISK_FULL")).toBeUndefined();
    // at most 200 characters, cut at a word and ended with an ellipsis
    const long = platformReason(`ERROR: [youtube] abc: ${"word ".repeat(60)}end`, "NOT_FOUND_OR_REMOVED")!;
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith("word…")).toBe(true);
  });
});

describe("the stand-in worker's jobs (R674 B)", () => {
  let tmp: string;
  let w: ToolWorker | undefined;
  const savedPath = process.env.PATH;
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ao-standin-"));
    process.env.PATH = `${FAKE_TOOLS_DIR}${delimiter}${savedPath ?? ""}`;
  });
  afterEach(async () => {
    await w?.close();
    w = undefined;
    process.env.PATH = savedPath;
    await rm(tmp, { recursive: true, force: true });
  });
  const job = async (worker: ToolWorker, params: Record<string, unknown>, input = "https://www.youtube.com/watch?v=aoTest00001") => {
    const h = { Authorization: `Bearer ${STUB_TOKEN}`, "Content-Type": "application/json" };
    const r = await fetch(`${worker.baseUrl}/jobs`, { method: "POST", headers: h, body: JSON.stringify({ type: "capture.download", input, output: join(tmp, `o${Math.random()}`), params }) });
    const { id } = (await r.json()) as { id: string };
    return (await (await fetch(`${worker.baseUrl}/jobs/${id}`, { headers: h })).json()) as { status: string; error?: Record<string, unknown>; result?: { meta: { infoJson: string[]; comments: string[] } } };
  };

  it("without ffmpeg a download in better quality is refused naming ffmpeg; ready, and listings, still run", async () => {
    w = await startToolWorker({ ffmpeg: false });
    for (const quality of ["best", "1080p", "720p", "audio"]) {
      expect([quality, await job(w, { tool: "yt-dlp", quality })]).toEqual([quality, { id: expect.any(String), type: "capture.download", progress: 1, status: "failed", error: { code: "TOOL_NOT_INSTALLED", message: "ffmpeg is not installed", tool: "ffmpeg" } }]);
    }
    expect((await job(w, { tool: "yt-dlp", quality: "ready" })).status).toBe("done");
    expect((await job(w, { tool: "yt-dlp" })).status).toBe("done");
    expect((await job(w, { tool: "yt-dlp", metadataOnly: true, quality: "720p" })).status).toBe("done");
    // nothing reached the downloader for the refused ones
    const asked = w.submitted.filter((j) => j.params.quality !== undefined).map((j) => j.params.quality);
    expect(asked).toEqual(["best", "1080p", "720p", "audio", "ready", "720p"]);
  });

  it("Instagram's own comment count stands beside its comments again; another site's stays as the downloader wrote it (FR-840)", async () => {
    w = await startToolWorker();
    const profile = join(tmp, "profile.json");
    process.env.FAKE_PROFILE_FILE = profile;
    try {
      for (const [platform, id, input, count, lists] of [
        ["instagram", "CrFaKe00001", "https://www.instagram.com/reel/CrFaKe00001/", 500, [2]],
        ["youtube", "CrFaKe00001", "https://www.youtube.com/watch?v=CrFaKe00001", 2, [2]],
        ["tiktok", "7100000000000000001", "https://www.tiktok.com/@fake/video/7100000000000000001", 500, []],
      ] as const) {
        await writeFile(profile, JSON.stringify({ platform, handle: "fake", displayName: "Fake", items: [{ id, caption: "c", timestamp: 1767312000, reportedComments: 500, comments: [{ id: "c1", text: "a" }, { id: "c2", text: "b" }] }] }));
        const { infoJson, comments } = (await job(w, { tool: "yt-dlp", includeComments: true, metadataOnly: true }, input)).result!.meta;
        const info = JSON.parse(await readFile(infoJson[0]!, "utf8")) as Record<string, unknown>;
        expect([platform, info.comment_count]).toEqual([platform, count]);
        expect(Object.keys(info).filter((k) => k === "comments" || k.startsWith("ao_"))).toEqual([]);
        expect(await Promise.all(comments.map(async (f) => (JSON.parse(await readFile(f, "utf8")) as unknown[]).length))).toEqual(lists);
      }
    } finally {
      delete process.env.FAKE_PROFILE_FILE;
    }
  });

  it("a failure carries the tool's last lines, and the platform's reason for the codes about the video", async () => {
    w = await startToolWorker();
    process.env.FAKE_TOOL_MODE = "notfound";
    try {
      expect((await job(w, { tool: "yt-dlp" })).error).toEqual({
        code: "NOT_FOUND_OR_REMOVED",
        message: "yt-dlp failed (NOT_FOUND_OR_REMOVED)",
        detail: "ERROR: [youtube] aoTest00001: Video unavailable. This video has been removed by the uploader",
        platformReason: "Video unavailable. This video has been removed by the uploader",
      });
      delete process.env.FAKE_TOOL_MODE;
      // The addresses in it without their queries, as the worker's `redact` leaves them.
      expect((await job(w, { tool: "yt-dlp" }, "https://www.tiktok.com/@fake.dancer/photo/7000000000000000002?_r=1")).error).toEqual({
        code: "EXTRACTOR_ERROR", message: "yt-dlp failed (EXTRACTOR_ERROR)", detail: "ERROR: Unsupported URL: https://www.tiktok.com/@fake.dancer/photo/7000000000000000002",
      });
    } finally {
      delete process.env.FAKE_TOOL_MODE;
    }
  });
});
