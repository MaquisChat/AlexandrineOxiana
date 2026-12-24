import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { helperHostUrl, helperReadRoots, jobLauncherPath, pageTextWorkerUrl } from "../../../packages/library/src/resources.js";
import { PAGE_SMOKES, probePage } from "./page-smoke.mjs";

const posix = process.platform === "linux" || process.platform === "darwin";

/** A shipped folder whose host answers each page with `replies` (by default, what each check expects). */
function fixture(replies = PAGE_SMOKES.map(({ answer }) => answer)) {
  const app = realpathSync(mkdtempSync(join(tmpdir(), "page 中 ")));
  onTestFinished(() => rmSync(app, { recursive: true, force: true }));
  const workers = join(app, "workers");
  mkdirSync(workers);
  if (posix) copyFileSync(jobLauncherPath(), join(app, "ao-job-launcher"));
  writeFileSync(join(workers, "page-text-worker.mjs"), "");
  writeFileSync(join(workers, "helper-host.mjs"), `
    const pages = ${JSON.stringify(PAGE_SMOKES.map((s) => s.html))};
    const replies = ${JSON.stringify(replies)};
    let input = "";
    process.stdin.setEncoding("latin1").on("data", (chunk) => {
      input += chunk;
      const [head] = input.split("\\n", 1);
      const [, , id, op, , length] = head.split(" ");
      const body = input.slice(head.length + 1);
      if (body.length < Number(length)) return;
      input = "";
      if (op === "start") return void process.stdout.write("1 page 1 loaded none 0\\n");
      if (op === "post") return void process.stdout.write("1 page 2 ready none 0\\n");
      const [answer, text] = replies[pages.indexOf(body)];
      const encoding = text === undefined ? "none" : /[^\\0-\\xff]/.test(text) ? "u16" : "l1";
      const bytes = Buffer.from(text ?? "", encoding === "u16" ? "utf16le" : "latin1");
      process.stdout.write("1 page " + id + " " + answer + " " + encoding + " " + bytes.length + "\\n");
      process.stdout.write(bytes);
    }).on("end", () => process.exit(1));
    process.stdout.write("1 page 0 hello none 0\\n");
  `);
  return app;
}

it("asks for an article, a whole page, a caption and a page without text, each in its own process", async () => {
  expect(PAGE_SMOKES.map((s) => s.mode)).toEqual(["article", "whole", "social", "article"]);
  const pids = await probePage(fixture());
  expect(new Set(pids).size).toBe(4);
  if (posix) for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
});

it.each(PAGE_SMOKES.map((s, i) => [i, s.mode]))("refuses one wrong answer (%i, %s) without repeating it", async (i) => {
  const replies = PAGE_SMOKES.map(({ answer }) => answer);
  replies[i] = [replies[i][0] === "null-whole" ? "whole-page" : replies[i][0], "private words"];
  await expect(probePage(fixture(replies))).rejects.toThrow(/^page text helper probe failed$/);
});

it("expects what the real helper answers", async () => {
  await probePage("", {
    launcher: posix ? jobLauncherPath() : undefined,
    host: fileURLToPath(helperHostUrl("page")), worker: fileURLToPath(pageTextWorkerUrl()), roots: helperReadRoots("page"),
  });
}, 60_000);
