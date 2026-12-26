#!/usr/bin/env node
// A stand-in for the media worker that answers `audio.transcribe` (a canned two-segment
// transcript, one segment flagged). Used through AO_WORKER_BIN, so the CLI tests can cover a
// finished transcription without a speech model or real audio. Started with `--one-job` it is the
// worker's one-job process instead (FR-828 point 4): the request is the first line of standard
// input (which then stays open as its life line), and it answers with `accepted` and `done` frames.
// It also answers the listing of a channel (two videos); the download of a video fails.
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const SEGMENTS = JSON.stringify([{ start: 0, end: 2, text: "Welcome to the market.", flags: [] }]);
const VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the market.\n";
const meta = (params) => ({ model: params?.model ?? "large-v3", detectedLanguages: ["en"], durationSec: 2, flaggedCount: 1 });

/** The transcription's result; its two files are written to the output folder unless the texts are to be returned. */
function transcribe(body) {
  if (body.params?.returnText === true) return { output: body.output, meta: meta(body.params), texts: { "segments.json": SEGMENTS, "transcript.vtt": VTT } };
  mkdirSync(body.output, { recursive: true });
  writeFileSync(join(body.output, "segments.json"), SEGMENTS);
  writeFileSync(join(body.output, "transcript.vtt"), VTT);
  return { output: body.output, meta: meta(body.params) };
}

/** The listing of a channel: two videos, in the one info file the real worker leaves. */
function list(body) {
  mkdirSync(body.output, { recursive: true });
  const file = join(body.output, "channel.info.json");
  const entries = ["aoTest00001", "aoTest00002"].map((id) => ({ _type: "url", id, url: `https://www.youtube.com/watch?v=${id}`, title: `Video ${id}` }));
  writeFileSync(file, JSON.stringify({ _type: "playlist", id: "UCaoTest", title: "Test channel - Videos", channel: "Test channel", uploader_id: "@aotest", entries }));
  return { output: body.output, meta: { files: [], infoJson: [file], comments: [], tool: "yt-dlp", toolVersion: "stub", partial: false } };
}

/** The result of a job this stand-in answers, or undefined. */
const answer = (body) => (body.type === "audio.transcribe" ? transcribe(body) : body.type === "capture.download" && body.params?.flatList === true ? list(body) : undefined);

const lines = createInterface({ input: process.stdin });

if (process.argv.includes("--one-job")) {
  const request = JSON.parse(await new Promise((resolve) => lines.once("line", resolve)));
  lines.once("close", () => process.exit(70));
  const frame = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  frame({ event: "accepted", pid: process.pid });
  const result = answer(request);
  if (!result) frame({ event: "failed", error: { code: "UNSUPPORTED", message: "stub" } });
  else frame({ event: "done", result });
  process.stdout.write("", () => process.exit(0));
} else {
  // The token is the first line of standard input, as the real worker takes it (R155); the stand-in
  // stops when its standard input closes, like the real one.
  const token = await new Promise((resolve) => lines.once("line", resolve));
  lines.once("close", () => process.exit(0));
  const jobs = new Map();
  let n = 0;

  if (process.env.AO_TEST_ENV_DUMP) writeFileSync(process.env.AO_TEST_ENV_DUMP, JSON.stringify(Object.keys(process.env)));

  const server = createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: { code: "UNAUTHORIZED", message: "no" } });
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/health") return send(200, { ok: true, versions: { yt_dlp: null } });
      if (req.method === "POST" && req.url === "/jobs") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const id = `j${++n}`;
        const result = answer(body);
        if (!result) jobs.set(id, { status: "failed", error: { code: "UNSUPPORTED", message: "stub" } });
        else jobs.set(id, { status: "done", result });
        return send(202, { id });
      }
      const m = /^\/jobs\/([^/]+)$/.exec(req.url ?? "");
      const job = m && jobs.get(m[1]);
      return job ? send(200, { id: m[1], progress: 1, ...job }) : send(404, { error: { code: "NOT_FOUND", message: "no" } });
    });
  });

  server.listen(0, "127.0.0.1", () => console.log(`AO_WORKER_READY port=${server.address().port}`));
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
  process.on("SIGTERM", () => process.exit(0));
}
